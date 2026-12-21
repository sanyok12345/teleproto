import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { StoreSession, StringSession } from "../../teleproto/sessions";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Writer } from "../../teleproto/tl/binary/Writer";
import { Buffer as BrowserBuffer } from "../../teleproto/platform";

vi.mock("#platform/events", () => import("../../teleproto/platform/events/browser.js"));
vi.mock("#platform/fs", () => import("../../teleproto/platform/fs/browser.js"));
vi.mock("#platform/net", () => import("../../teleproto/platform/net/browser.js"));
vi.mock("#platform/storage", () => import("../../teleproto/platform/storage/browser.js"));
vi.mock("#platform/system", () => import("../../teleproto/platform/system/browser.js"));
vi.mock("#platform/webauthn", () => import("../../teleproto/platform/webauthn/browser.js"));
vi.mock("../../teleproto/platform/buffer", () => import("buffer/index.js"));

afterEach(() => {
    vi.unstubAllGlobals();
});

test("the browser client reads complete TL messages across WebSocket frames", async () => {
    const ws = { onopen: vi.fn(), onmessage: vi.fn(), close: vi.fn() };
    vi.stubGlobal("WebSocket", class { constructor() { return ws; } });
    const client = new TelegramClient(new StringSession(""), 1, "hash", {});
    expect(client._transport.webSocket).toBe(true);
    const socket = new client._transport.socket();
    const ready = socket.connect(443, "example.test");
    ws.onopen();
    await ready;
    const id = bigInt("7000000000000000001");
    const bytes = new Api.MsgsAck({ msgIds: [id, id.next()] }).getBytes();
    const data = socket.readExactly(bytes.length);
    const tail = socket.readExactly(1);
    ws.onmessage({ data: Uint8Array.from(bytes.subarray(0, 3)).buffer });
    ws.onmessage({ data: Uint8Array.of(...bytes.subarray(3), 42).buffer });
    const packet = await data;
    expect(BrowserBuffer).not.toBe(Buffer);
    expect(BrowserBuffer.isBuffer(packet)).toBe(true);
    const result = new Reader(packet).tgReadObject();
    expect(result.msgIds[1].minus(id).eq(1)).toBe(true);
    expect(JSON.parse(JSON.stringify(result)).msgIds).toEqual([id.toString(), id.next().toString()]);
    expect((await tail)[0]).toBe(42);
    await socket.close();
});

test("the browser buffer preserves UTF-8 byte lengths and signed longs", () => {
    const writer = new Writer();
    const text = "ไทย🙂 мир".repeat(40);
    writer.bytes(text);
    writer.long(bigInt("-9223372036854775808"));
    const reader = new Reader(writer.finish());
    expect(reader.tgReadString()).toBe(text);
    expect(reader.readLong().toString()).toBe("-9223372036854775808");
});

test("browser sessions restore exact access hashes and only clear their own keys", async () => {
    const entries = new Map([["other", "value"]]);
    vi.stubGlobal("localStorage", {
        get length() { return entries.size; },
        key: (index: number) => Array.from(entries.keys())[index],
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => entries.set(key, value),
        removeItem: (key: string) => entries.delete(key),
    });
    const session = new StoreSession("main");
    session.setDC(4, "example.test", 443);
    const hash = bigInt("-3555555555555555555");
    session.processEntities([new Api.User({ id: bigInt(42), accessHash: hash })]);
    const restored = new StoreSession("main");
    await restored.load();
    expect(restored.dcId).toBe(4);
    const peer = restored.getInputEntity(42) as Api.InputPeerUser;
    expect(peer.accessHash.eq(hash)).toBe(true);
    restored.delete();
    expect([...entries]).toEqual([["other", "value"]]);
});

function passkeyClient(respond: (request: Api.AnyRequest) => unknown) {
    const client = new TelegramClient(new StringSession(""), 1, "hash", {});
    const requests: Api.AnyRequest[] = [];
    client.invoke = (async (request: Api.AnyRequest) => {
        requests.push(request);
        return respond(request);
    }) as unknown as TelegramClient["invoke"];
    return { client, requests };
}

const credentialBytes = (...values: number[]) => Uint8Array.from(values).buffer;
const credentialText = (value: string) => new TextEncoder().encode(value).buffer;

test("browser clients sign in with passkeys through WebAuthn by default", async () => {
    const get = vi.fn(async (_options: { publicKey: any }) => ({
        id: "AQID",
        rawId: credentialBytes(1, 2, 3),
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
            clientDataJSON: credentialText('{"type":"webauthn.get"}'),
            authenticatorData: credentialBytes(9, 8),
            signature: credentialBytes(0xfb, 0xff),
            userHandle: credentialBytes(0x80),
        },
    }));
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", { credentials: { get } });
    const { client, requests } = passkeyClient((request) => {
        if (request instanceof Api.auth.InitPasskeyLogin) {
            const data = JSON.stringify({
                challenge: "-_8",
                rpId: "telegram.org",
                allowCredentials: [{ id: "AQID", type: "public-key" }],
            });
            return new Api.auth.PasskeyLoginOptions({ options: new Api.DataJSON({ data }) });
        }
        if (request instanceof Api.auth.FinishPasskeyLogin) {
            return new Api.auth.Authorization({ user: new Api.User({ id: bigInt(1), accessHash: bigInt(2) }) });
        }
        throw new Error(request.className);
    });

    await client.signInWithPasskey();

    const options = get.mock.calls[0][0].publicKey;
    expect([...new Uint8Array(options.challenge)]).toEqual([0xfb, 0xff]);
    expect(options.rpId).toBe("telegram.org");
    expect([...new Uint8Array(options.allowCredentials[0].id)]).toEqual([1, 2, 3]);
    const credential = (requests[1] as Api.auth.FinishPasskeyLogin).credential as Api.InputPasskeyCredentialPublicKey;
    const response = credential.response as Api.InputPasskeyResponseLogin;
    expect([credential.id, credential.rawId]).toEqual(["AQID", "AQID"]);
    expect(response.clientData.data).toBe('{"type":"webauthn.get"}');
    expect([...response.authenticatorData]).toEqual([9, 8]);
    expect([...response.signature]).toEqual([0xfb, 0xff]);
    expect([...(response.userHandle as unknown as Uint8Array)]).toEqual([0x80]);
});

test("browser clients add passkeys through WebAuthn by default", async () => {
    const create = vi.fn(async (_options: { publicKey: any }) => ({
        id: "BAU",
        rawId: credentialBytes(4, 5),
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
            clientDataJSON: credentialText('{"type":"webauthn.create"}'),
            attestationObject: credentialBytes(0xa3),
            getTransports: () => ["internal"],
        },
    }));
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", { credentials: { create } });
    const { client, requests } = passkeyClient((request) => {
        if (request instanceof Api.account.InitPasskeyRegistration) {
            const data = JSON.stringify({
                challenge: "AA",
                rp: { id: "telegram.org", name: "Telegram" },
                user: { id: "_w", name: "user", displayName: "User" },
                pubKeyCredParams: [{ type: "public-key", alg: -7 }],
                excludeCredentials: [{ id: "AQID", type: "public-key" }],
            });
            return new Api.account.PasskeyRegistrationOptions({ options: new Api.DataJSON({ data }) });
        }
        if (request instanceof Api.account.RegisterPasskey) return new Api.Passkey({ id: "BAU", name: "Passkey", date: 1 });
        throw new Error(request.className);
    });

    await client.addPasskey();

    const options = create.mock.calls[0][0].publicKey;
    expect([...new Uint8Array(options.challenge)]).toEqual([0]);
    expect([...new Uint8Array(options.user.id)]).toEqual([0xff]);
    expect([...new Uint8Array(options.excludeCredentials[0].id)]).toEqual([1, 2, 3]);
    const credential = (requests[1] as Api.account.RegisterPasskey).credential as Api.InputPasskeyCredentialPublicKey;
    const response = credential.response as Api.InputPasskeyResponseRegister;
    expect([credential.id, credential.rawId]).toEqual(["BAU", "BAU"]);
    expect(response.clientData.data).toBe('{"type":"webauthn.create"}');
    expect([...response.attestationData]).toEqual([0xa3]);
});

test("browser clients without WebAuthn fail only when a passkey is needed", async () => {
    vi.stubGlobal("navigator", {});
    const { client, requests } = passkeyClient(() => new Api.account.Passkeys({ passkeys: [] }));
    await expect(client.signInWithPasskey()).rejects.toThrow("passkeyAuthenticator");
    await expect(client.addPasskey()).rejects.toThrow("passkeyAuthenticator");
    expect(requests).toHaveLength(0);
    await expect(client.getPasskeys()).resolves.toEqual([]);
});
