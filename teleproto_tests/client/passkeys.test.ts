import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import type { PasskeyAssertionJSON, PasskeyAuthenticator, PasskeyRegistrationJSON } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { SessionPasswordNeededError } from "../../teleproto/errors/RPCErrorList";
import { Reader } from "../../teleproto/tl/binary/Reader";

const base64url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

const options = (data: unknown) => new Api.DataJSON({ data: JSON.stringify(data) });

const assertion: PasskeyAssertionJSON = {
    id: "Y3JlZA",
    rawId: "Y3JlZA",
    type: "public-key",
    response: {
        clientDataJSON: base64url('{"type":"webauthn.get","challenge":"AAEC"}'),
        authenticatorData: base64url(Uint8Array.of(1, 2, 3, 250)),
        signature: base64url(Uint8Array.of(0xff, 0xfe, 0x00, 0x3e, 0x3f)),
        userHandle: base64url("2:42"),
    },
};

const user = new Api.User({ id: bigInt(42), accessHash: bigInt(7), firstName: "Passkey", premium: true });

async function connected(passkeyAuthenticator?: PasskeyAuthenticator) {
    const session = new MemorySession();
    session.setDC(2, "149.154.167.50", 443);
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, 3));
    session.setAuthKey(key);
    const client = new TelegramClient(session, 5, "api-hash", { passkeyAuthenticator });
    const requests: Api.AnyRequest[] = [];
    const dcs: number[] = [];
    const responses = new Map<string, (request: Api.AnyRequest) => unknown>();
    client.invoke = (async (request: Api.AnyRequest) => {
        requests.push(request);
        dcs.push(client.session.dcId);
        const respond = responses.get(request.className);
        if (!respond) throw new Error(`Unexpected ${request.className}`);
        return respond(request);
    }) as unknown as TelegramClient["invoke"];
    const switchDC = vi.fn(async (dcId: number) => client.session.setDC(dcId, "149.154.175.100", 443));
    client._switchDC = switchDC as unknown as TelegramClient["_switchDC"];
    return { client, key, requests, dcs, responses, switchDC };
}

function sent(request: Api.auth.FinishPasskeyLogin) {
    const reader = new Reader(request.getBytes());
    reader.readInt();
    const login = Api.auth.FinishPasskeyLogin.fromReader(reader);
    return { login, response: (login.credential as Api.InputPasskeyCredentialPublicKey).response as Api.InputPasskeyResponseLogin };
}

test("signInWithPasskey signs with the client authenticator and the client credentials", async () => {
    const getAssertion = vi.fn(async () => assertion);
    const { client, requests, responses, switchDC } = await connected({ getAssertion, createCredential: vi.fn() });
    const request = { challenge: "AAEC", rpId: "telegram.org", userVerification: "required" };
    responses.set("auth.InitPasskeyLogin", () => new Api.auth.PasskeyLoginOptions({ options: options({ publicKey: request }) }));
    responses.set("auth.FinishPasskeyLogin", () => new Api.auth.Authorization({ user }));

    await expect(client.signInWithPasskey()).resolves.toBe(user);

    expect(getAssertion).toHaveBeenCalledWith(request);
    const [init, finish] = requests as [Api.auth.InitPasskeyLogin, Api.auth.FinishPasskeyLogin];
    expect([init.apiId, init.apiHash]).toEqual([5, "api-hash"]);
    const { login, response } = sent(finish);
    const credential = login.credential as Api.InputPasskeyCredentialPublicKey;
    expect([credential.id, credential.rawId]).toEqual(["Y3JlZA", "Y3JlZA"]);
    expect(response.clientData.data).toBe('{"type":"webauthn.get","challenge":"AAEC"}');
    expect([...response.authenticatorData]).toEqual([1, 2, 3, 250]);
    expect([...response.signature]).toEqual([0xff, 0xfe, 0x00, 0x3e, 0x3f]);
    expect(response.userHandle).toBe("2:42");
    expect(login.fromDcId).toBeNull();
    expect(login.fromAuthKeyId).toBeNull();
    expect(switchDC).not.toHaveBeenCalled();
    expect(client._selfInputPeer?.userId.toJSNumber()).toBe(42);
    expect(client._premium).toBe(true);
});

test("finishPasskeyLogin goes to the DC of the user handle and names the login DC", async () => {
    const { client, key, requests, dcs, responses, switchDC } = await connected();
    responses.set("auth.InitPasskeyLogin", () => new Api.auth.PasskeyLoginOptions({ options: options({ challenge: "AAEC" }) }));
    responses.set("auth.FinishPasskeyLogin", () => new Api.auth.Authorization({ user }));
    const initKeyId = key.keyId!;

    await expect(client.initPasskeyLogin()).resolves.toEqual({ challenge: "AAEC" });
    await client.finishPasskeyLogin({ ...assertion, response: { ...assertion.response, userHandle: base64url("4:42") } });

    expect(switchDC).toHaveBeenCalledWith(4);
    expect(dcs).toEqual([2, 4]);
    const finish = requests[1] as Api.auth.FinishPasskeyLogin;
    expect(finish.fromDcId).toBe(2);
    expect(finish.fromAuthKeyId).toBe(initKeyId);
    const { login } = sent(finish);
    expect(login.fromDcId).toBe(2);
    expect(BigInt.asUintN(64, BigInt(login.fromAuthKeyId!.toString()))).toBe(BigInt(initKeyId.toString()));
});

test("finishPasskeyLogin passes an unknown user handle through and stays on the current DC", async () => {
    const { client, requests, responses, switchDC } = await connected();
    responses.set("auth.FinishPasskeyLogin", () => new Api.auth.Authorization({ user }));

    await client.finishPasskeyLogin({ ...assertion, response: { ...assertion.response, userHandle: base64url(Uint8Array.of(0x80, 0x00, 0xff)) } });
    await client.finishPasskeyLogin({ ...assertion, response: { ...assertion.response, userHandle: null } });

    expect(switchDC).not.toHaveBeenCalled();
    const [raw, empty] = requests as Api.auth.FinishPasskeyLogin[];
    const handle = (raw.credential as Api.InputPasskeyCredentialPublicKey).response as Api.InputPasskeyResponseLogin;
    expect(Buffer.from(handle.userHandle as unknown as Uint8Array)).toEqual(Buffer.from([0x80, 0x00, 0xff]));
    expect(raw.getBytes().includes(Buffer.from([3, 0x80, 0x00, 0xff]))).toBe(true);
    expect(sent(raw).login.fromDcId).toBeNull();
    expect(sent(empty).response.userHandle).toBe("");
});

test("finishPasskeyLogin continues with the 2FA password", async () => {
    const { client, responses } = await connected();
    responses.set("auth.FinishPasskeyLogin", (request) => {
        throw new SessionPasswordNeededError({ request });
    });
    const signInWithPassword = vi.fn<TelegramClient["signInWithPassword"]>(async () => user);
    client.signInWithPassword = signInWithPassword;
    const password = async () => "secret";

    await expect(client.finishPasskeyLogin(assertion, { password })).resolves.toBe(user);

    const [credentials, params] = signInWithPassword.mock.calls[0];
    expect(credentials).toEqual({ apiId: 5, apiHash: "api-hash" });
    expect(params.password).toBe(password);
    const failure = new Error("PASSWORD_HASH_INVALID");
    expect(() => params.onError(failure)).toThrow(failure);
    expect(client._selfInputPeer?.userId.toJSNumber()).toBe(42);
});

test("finishPasskeyLogin rejects a sign up answer", async () => {
    const { client, responses } = await connected();
    responses.set("auth.FinishPasskeyLogin", () => new Api.auth.AuthorizationSignUpRequired({}));
    await expect(client.finishPasskeyLogin(assertion)).rejects.toThrow("does not exist");
    expect(client._selfInputPeer).toBeUndefined();
});

test("without an authenticator only the high-level methods fail, before any request", async () => {
    const { client, requests, responses } = await connected();
    responses.set("auth.InitPasskeyLogin", () => new Api.auth.PasskeyLoginOptions({ options: options({ challenge: "AAEC" }) }));

    await expect(client.signInWithPasskey()).rejects.toThrow("passkeyAuthenticator");
    await expect(client.addPasskey()).rejects.toThrow("passkeyAuthenticator");
    expect(requests).toHaveLength(0);
    await expect(client.initPasskeyLogin()).resolves.toEqual({ challenge: "AAEC" });
});

test("an authenticator set after construction is used", async () => {
    const { client, responses } = await connected();
    responses.set("auth.InitPasskeyLogin", () => new Api.auth.PasskeyLoginOptions({ options: options({ challenge: "AAEC" }) }));
    responses.set("auth.FinishPasskeyLogin", () => new Api.auth.Authorization({ user }));
    const getAssertion = vi.fn(async () => assertion);
    client.passkeyAuthenticator = { getAssertion, createCredential: vi.fn() };

    await expect(client.signInWithPasskey()).resolves.toBe(user);
    expect(getAssertion).toHaveBeenCalledWith({ challenge: "AAEC" });
});

test("addPasskey registers the credential created by the client authenticator", async () => {
    const registration: PasskeyRegistrationJSON = {
        id: "bmV3",
        rawId: "bmV3",
        type: "public-key",
        response: {
            clientDataJSON: base64url('{"type":"webauthn.create"}'),
            attestationObject: base64url(Uint8Array.of(0xa3, 0x63, 0x66)),
            transports: ["internal"],
        },
    };
    const createCredential = vi.fn(async () => registration);
    const { client, requests, responses } = await connected({ getAssertion: vi.fn(), createCredential });
    const creation = {
        challenge: "AAEC",
        rp: { id: "telegram.org", name: "Telegram" },
        user: { id: "Mjo0Mg", name: "user", displayName: "User" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    };
    const passkey = new Api.Passkey({ id: "bmV3", name: "Passkey", date: 1700000000 });
    responses.set("account.InitPasskeyRegistration", () => new Api.account.PasskeyRegistrationOptions({ options: options({ publicKey: creation }) }));
    responses.set("account.RegisterPasskey", () => passkey);

    await expect(client.addPasskey()).resolves.toBe(passkey);

    expect(createCredential).toHaveBeenCalledWith(creation);
    const credential = (requests[1] as Api.account.RegisterPasskey).credential as Api.InputPasskeyCredentialPublicKey;
    const response = credential.response as Api.InputPasskeyResponseRegister;
    expect([credential.id, credential.rawId]).toEqual(["bmV3", "bmV3"]);
    expect(response.clientData.data).toBe('{"type":"webauthn.create"}');
    expect([...response.attestationData]).toEqual([0xa3, 0x63, 0x66]);
});

test("getPasskeys lists and deletePasskey removes passkeys by id", async () => {
    const { client, requests, responses } = await connected();
    const passkey = new Api.Passkey({ id: "bmV3", name: "Passkey", date: 1700000000, lastUsageDate: 1700000100 });
    responses.set("account.GetPasskeys", () => new Api.account.Passkeys({ passkeys: [passkey] }));
    responses.set("account.DeletePasskey", () => true);

    await expect(client.getPasskeys()).resolves.toEqual([passkey]);
    await expect(client.deletePasskey("bmV3")).resolves.toBe(true);
    expect((requests[1] as Api.account.DeletePasskey).id).toBe("bmV3");
});
