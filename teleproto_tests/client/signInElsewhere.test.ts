import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api, type PasskeyAssertionJSON, type TelegramClient } from "../../teleproto";
import { knownKey } from "../network/fakeServer";
import { Telegram, after, countNewKeys, ownUser, question, refusal, signedIn } from "../network/dc/telegram";

beforeEach(() => {
    vi.useFakeTimers();
    countNewKeys();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const api = { apiId: 1, apiHash: "hash" };
const base64url = (value: string) => Buffer.from(value).toString("base64url");
const token = Buffer.alloc(4, 1);

async function starting(answer: ConstructorParameters<typeof Telegram>[0], options = {}) {
    const telegram = new Telegram(answer);
    const client = telegram.client(options);
    client.session.setAuthKey(undefined, 2);
    await after(100, client.connect());
    telegram.asked.length = 0;
    return { telegram, client };
}

const isAtHomeAt = (client: TelegramClient, dcId: number) => [client.session.dcId, client._selfInputPeer?.userId.toString(), client._dcenters.get(dcId).authorized];

test("a bot of another data center is followed there, and its token goes out once at each", async () => {
    const { telegram, client } = await starting((request, place) => {
        if (!(request instanceof Api.auth.ImportBotAuthorization)) return undefined;
        return place === "dc4" ? signedIn(ownUser({ bot: true })) : refusal(303, "USER_MIGRATE_4");
    });
    await after(1000, client.signInBot(api, { botAuthToken: "1:a" }));
    expect(telegram.askedSince(/ImportBot|Export|ImportAuth/)).toEqual([
        "auth.ImportBotAuthorization at dc2",
        "auth.ImportBotAuthorization at dc4",
        "auth.ExportAuthorization at dc4",
        "auth.ImportAuthorization at dc2",
    ]);
    expect([...isAtHomeAt(client, 4), client._bot]).toEqual([4, "1", true, true]);
    await client.destroy();
});

test("a login by QR code is imported at the data center of the account, then the client moves there", async () => {
    const { telegram, client } = await starting((request) => {
        if (request instanceof Api.auth.ExportLoginToken) return new Api.auth.LoginTokenMigrateTo({ dcId: 4, token });
        return request instanceof Api.auth.ImportLoginToken ? new Api.auth.LoginTokenSuccess({ authorization: signedIn() }) : undefined;
    });
    const user = await after(1000, client.signInUserWithQrCode(api, { qrCode: async () => {}, onError: () => {} }));
    expect((user as Api.User).id.toString()).toBe("1");
    expect(telegram.askedSince(/LoginToken/)).toEqual(["auth.ExportLoginToken at dc2", "auth.ImportLoginToken at dc4"]);
    expect([isAtHomeAt(client, 4), telegram.dialed.slice(0, 3)]).toEqual([[4, "1", true], ["dc2", "dc4", "dc4"]]);
    expect((await after(100, client.invoke(question()))).thisDc).toBe(4);
    await client.destroy();
});

test("a login by QR code that needs a password goes on at the data center of the account", async () => {
    const { telegram, client } = await starting((request) => {
        if (request instanceof Api.auth.ExportLoginToken) return new Api.auth.LoginTokenMigrateTo({ dcId: 4, token });
        return request instanceof Api.auth.ImportLoginToken ? refusal(401, "SESSION_PASSWORD_NEEDED") : undefined;
    });
    const signInWithPassword = vi.spyOn(client, "signInWithPassword").mockImplementation(async () => (await client.invoke(question()), ownUser()));
    await after(1000, client.signInUserWithQrCode(api, { qrCode: async () => {}, onError: () => {} }));
    expect([signInWithPassword.mock.calls.length, telegram.askedSince(/Nearest/), client.session.dcId]).toEqual([1, ["help.GetNearestDc at dc4"], 4]);
    await client.destroy();
});

test("a login by QR code aborted while the other data center is connected does not sign in", async () => {
    const { telegram, client } = await starting((request) => (request instanceof Api.auth.ExportLoginToken ? new Api.auth.LoginTokenMigrateTo({ dcId: 4, token }) : undefined));
    telegram.accept = () => new Promise((resolve) => setTimeout(resolve, 500));
    const controller = new AbortController();
    const login = client.signInUserWithQrCode(api, { qrCode: async () => {}, onError: () => {}, abortSignal: controller.signal }).catch(({ name }) => name);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await after(1000, login)).toBe("AbortError");
    expect([telegram.askedSince(/LoginToken/), client.session.dcId, client._network.getSession(4).load]).toEqual([["auth.ExportLoginToken at dc2"], 2, 0]);
    await client.destroy();
});

test("a login that a program makes by itself at another data center is not that of the client", async () => {
    const { client } = await starting((request, place) => (request instanceof Api.auth.SignIn && place === "dc4" ? signedIn() : undefined));
    const signIn = new Api.auth.SignIn({ phoneNumber: "1", phoneCodeHash: "2", phoneCode: "3" });
    expect(await after(1000, client.invoke(signIn, 4))).toBeInstanceOf(Api.auth.Authorization);
    expect([client._selfInputPeer, client._bot, client.session.dcId]).toEqual([undefined, undefined, 2]);
    await client.destroy();
});

test.each([5, 1])("a passkey is accepted where the account lives and names where the login began, with %i attempts", async (requestRetries) => {
    const seen: string[] = [];
    const { client } = await starting((request, place) => {
        if (request instanceof Api.auth.InitPasskeyLogin) return new Api.auth.PasskeyLoginOptions({ options: new Api.DataJSON({ data: '{"challenge":"AAEC"}' }) });
        if (!(request instanceof Api.auth.FinishPasskeyLogin)) return undefined;
        seen.push(`${place} from dc ${request.fromDcId} with ${request.fromAuthKeyId}`);
        return place === "dc4" ? signedIn() : refusal(303, "USER_MIGRATE_4");
    }, { requestRetries });
    const response = { clientDataJSON: base64url("{}"), authenticatorData: base64url("a"), signature: base64url("s"), userHandle: base64url("4:1") };
    const assertion: PasskeyAssertionJSON = { id: "key", rawId: "key", type: "public-key", response };
    const user = await after(2000, client.initPasskeyLogin().then(() => client.finishPasskeyLogin(assertion)));
    const origin = `from dc 2 with ${BigInt.asIntN(64, BigInt(knownKey().keyId!.toString()))}`;
    expect([user.id.toString(), seen, isAtHomeAt(client, 4)]).toEqual(["1", [`dc2 ${origin}`, `dc4 ${origin}`], [4, "1", true]]);
    await client.destroy();
});
