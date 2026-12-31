import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, errors, TelegramClient } from "../../teleproto";
import { Logger } from "../../teleproto/extensions";
import type { MTProtoSender, RequestState } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const refusal = (name: string, request: Api.AnyRequest = new Api.updates.GetState(), errorCode = 400) =>
    errors.RPCMessageToError(new Api.RpcError({ errorCode, errorMessage: name }), request);
const user = new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true });
const authorization = new Api.auth.Authorization({ user });
const sentCode = new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeApp({ length: 5 }), phoneCodeHash: "hash" });

function signingIn(answer: (request: Api.AnyRequest) => unknown = () => sentCode) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._sender = { userDisconnected: false, disconnect: async () => {} } as unknown as MTProtoSender;
    vi.spyOn(client, "invoke").mockImplementation(async (request) => {
        if (client._sender?.userDisconnected) throw new Error("Cannot send requests while disconnected");
        if (request instanceof Api.help.GetConfig) return new Promise(() => {});
        return answer(request) as never;
    });
    const failures: string[] = [];
    const onError = (error: Error) => void failures.push(error.message);
    return { client, failures, onError, api: { apiId: 1, apiHash: "hash" } };
}

const PRIME = Buffer.from(
    "c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c3720fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b",
    "hex"
);

const closed = async (): Promise<never> => {
    throw new Error("readline was closed");
};

test.each([{ phoneNumber: closed }, { phoneNumber: "+1" }])("a sign-in step that fails at once is repeated once a second", async (phone) => {
    const { client, failures, onError, api } = signingIn();
    void client.signInUser(api, { ...phone, phoneCode: closed, onError });
    await vi.advanceTimersByTimeAsync(0);
    expect(failures).toHaveLength(10);
    await vi.advanceTimersByTimeAsync(5000);
    expect(failures).toHaveLength(15);
});

test("wrong codes are asked for again without a pause", async () => {
    const { client, failures, onError, api } = signingIn((request) => {
        if (!(request instanceof Api.auth.SignIn)) return sentCode;
        if (request.phoneCode !== "7") throw refusal("PHONE_CODE_INVALID", request);
        return authorization;
    });
    let code = 0;
    const signedIn = client.signInUser(api, { phoneNumber: "+1", phoneCode: async () => String(++code), onError });
    await vi.advanceTimersByTimeAsync(0);
    expect([await signedIn, failures.length]).toEqual([user, 6]);
});

test.each(["code", "password", "token"])("a stopped client ends the %s step", async (step) => {
    const { client, onError, api } = signingIn();
    Object.assign(client._sender!, { userDisconnected: true });
    const login =
        step === "code"
            ? client.signInUser(api, { phoneNumber: async () => "+1", phoneCode: closed, onError })
            : step === "password"
              ? client.signInWithPassword(api, { password: closed, onError })
              : client.signInBot(api, { botAuthToken: () => "" });
    const ended = expect(login).rejects.toThrow(step === "token" ? "a valid BotToken is required" : "Cannot send requests while disconnected");
    await vi.advanceTimersByTimeAsync(0);
    await ended;
});

test("an email code that fails at once does not freeze the process", async () => {
    let asked = 0;
    const { client } = signingIn((request) => {
        if (request instanceof Api.account.GetPassword) {
            const algo = new Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow({ salt1: Buffer.alloc(8), salt2: Buffer.alloc(8), g: 3, p: Buffer.alloc(256, 255) });
            return new Api.account.Password({ newAlgo: algo, newSecureAlgo: new Api.SecurePasswordKdfAlgoUnknown(), secureRandom: Buffer.alloc(8) });
        }
        throw new errors.EmailUnconfirmedError({ request, capture: 6 });
    });
    void client.updateTwoFaSettings({ newPassword: "", currentPassword: "x", email: "a@b.c", emailCodeCallback: closed, onEmailCodeError: () => void asked++ });
    await vi.advanceTimersByTimeAsync(3000);
    expect(asked).toBe(13);
});

const token = () => new Api.auth.LoginToken({ expires: 1, token: Buffer.from("fbefff01", "hex") });

test.each(["scanned", "aborted"])("a QR sign-in that is %s leaves nothing behind", async (how) => {
    let isScanned = false;
    const { client, onError, api } = signingIn(() => (isScanned ? new Api.auth.LoginTokenSuccess({ authorization }) : token()));
    const controller = new AbortController();
    const shown = vi.fn(() => new Promise<void>(() => {}));
    const login = client.signInUserWithQrCode(api, { qrCode: shown, onError, abortSignal: controller.signal }).catch((error) => error.name);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown).toHaveBeenCalledTimes(3);
    expect(shown).toHaveBeenCalledWith({ expires: 1, token: token().token, url: "tg://login?token=--__AQ" });
    if (how === "scanned") {
        isScanned = true;
        const [[, scanned]] = client.listEventHandlers();
        scanned(new Api.UpdateLoginToken());
    } else {
        controller.abort();
    }
    expect(await login).toEqual(how === "scanned" ? user : "AbortError");
    await vi.advanceTimersByTimeAsync(0);
    expect([getEventListeners(controller.signal, "abort").length, vi.getTimerCount(), client.listEventHandlers().length]).toEqual([0, 0, 0]);
});

const success = new Api.auth.LoginTokenSuccess({ authorization });

function scanning(...answers: unknown[]) {
    const signing = signingIn((request) => {
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        if (answer instanceof Error && !(request instanceof Api.account.GetPassword)) throw answer;
        return answer;
    });
    const steps: string[] = [];
    vi.spyOn(signing.client._network, "askWithoutLogin").mockImplementation((dcId, request) => {
        steps.push(`${request.className} at ${dcId}`);
        return signing.client.invoke(request);
    });
    vi.spyOn(signing.client, "_switchDC").mockImplementation(async (dcId) => Boolean(steps.push(`moved to ${dcId}`)));
    const times: number[] = [];
    const startedAt = Date.now();
    const qrCode = async () => void times.push((Date.now() - startedAt) / 1000);
    const password = vi.spyOn(signing.client, "signInWithPassword").mockResolvedValue(user);
    const controller = new AbortController();
    const login = signing.client.signInUserWithQrCode(signing.api, { qrCode, onError: signing.onError, abortSignal: controller.signal });
    login.catch(() => {});
    return { ...signing, login, times, steps, password, controller };
}

test("a confirmation is noticed without an update about it", async () => {
    const plain = scanning(token(), success);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await plain.login).toBe(user);
    const secured = scanning(token(), refusal("SESSION_PASSWORD_NEEDED", undefined, 401));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await secured.login).toBe(user);
    expect(secured.password).toHaveBeenCalledTimes(1);
});

test("a question about a shown code is repeated after an error of the server", async () => {
    const busy = refusal("INTERNAL", undefined, 500);
    const { login, times } = scanning(token(), busy, busy, busy, token(), success);
    await vi.advanceTimersByTimeAsync(80_000);
    expect([await login, times]).toEqual([user, [0, 45]]);
    const refused = scanning(refusal("API_ID_INVALID"));
    await expect(refused.login).rejects.toMatchObject({ errorMessage: "API_ID_INVALID" });
});

test("an account of another data center signs in there before the client moves", async () => {
    const migrate = new Api.auth.LoginTokenMigrateTo({ dcId: 4, token: Buffer.alloc(1) });
    const imported = "auth.ImportLoginToken at 4";
    const moved = scanning(token(), migrate, success);
    await vi.advanceTimersByTimeAsync(30_000);
    expect([await moved.login, moved.steps, moved.client._selfInputPeer?.userId.toString()]).toEqual([user, [imported, "moved to 4"], "1"]);
    const secured = scanning(token(), migrate, refusal("SESSION_PASSWORD_NEEDED", undefined, 401));
    await vi.advanceTimersByTimeAsync(30_000);
    expect([await secured.login, secured.steps, secured.password.mock.calls.length]).toEqual([user, [imported, "moved to 4"], 1]);
    const expired = scanning(token(), migrate, refusal("AUTH_TOKEN_EXPIRED"), token(), success);
    await vi.advanceTimersByTimeAsync(70_000);
    expect([await expired.login, expired.steps, expired.times]).toEqual([user, [imported], [0, 35]]);
});

test("a final answer of Telegram ends the QR sign-in", async () => {
    for (const [code, errorMessage] of [[401, "SESSION_REVOKED"], [400, "PHONE_NUMBER_BANNED"], [406, "UPDATE_APP_TO_LOGIN"], [420, "FLOOD_WAIT_300"]] as const) {
        const { login } = scanning(token(), refusal(errorMessage, undefined, code));
        await vi.advanceTimersByTimeAsync(30_000);
        await expect(login).rejects.toMatchObject({ errorMessage });
    }
});

test("logging out ends a QR sign-in", async () => {
    const { login, client } = scanning(token(), new Error("Cannot send requests while disconnected"));
    await vi.advanceTimersByTimeAsync(1000);
    client._sender = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(login).rejects.toThrow("while disconnected");
});

test("the QR callback keeps its object", async () => {
    const { client, api, onError } = signingIn(() => (shown.length ? success : token()));
    const shown: unknown[] = [];
    const params = {
        onError,
        name: "screen",
        async qrCode() {
            shown.push(this.name);
        },
    };
    const login = client.signInUserWithQrCode(api, params);
    await vi.advanceTimersByTimeAsync(30_000);
    expect([await login, shown]).toEqual([user, ["screen"]]);
});

test("a destroyed client ends a QR sign-in at once", async () => {
    const { login, client } = scanning(token());
    await vi.advanceTimersByTimeAsync(1000);
    const ended = expect(login).rejects.toThrow("Cannot send requests while disconnected");
    Object.assign(client._sender!, { userDisconnected: true });
    await client.destroy();
    await vi.advanceTimersByTimeAsync(0);
    await ended;
    expect(vi.getTimerCount()).toBe(0);
});

test("a cancelled QR sign-in does not cut off the password step", async () => {
    const { login, password, controller } = scanning(token(), refusal("SESSION_PASSWORD_NEEDED", undefined, 401));
    let enter!: (user: Api.TypeUser) => void;
    password.mockImplementation(() => new Promise((resolve) => (enter = resolve)));
    await vi.advanceTimersByTimeAsync(30_000);
    controller.abort();
    enter(user);
    expect(await login).toBe(user);
});

test("a busy server at the start does not look like a missing login", async () => {
    const run = (failures: Error[], params: object) => {
        const { client } = signingIn((request) => {
            if (request instanceof Api.updates.GetState && failures.length) throw failures.shift();
            return sentCode;
        });
        client._mainConnection.isStarted = true;
        Object.assign(client._sender!, { isConnected: () => true });
        const flow = vi.spyOn(client, "signInUser").mockResolvedValue(user);
        const bot = vi.spyOn(client, "signInBot").mockResolvedValue(user);
        return { started: client.start(params as never), flow, bot };
    };
    const phone = { phoneNumber: "+1", phoneCode: closed, onError: () => {} };
    const busy = run([refusal("Timeout", undefined, -503), refusal("FLOOD_WAIT_70", undefined, 420)], phone);
    await vi.advanceTimersByTimeAsync(3000);
    await busy.started;
    expect(busy.flow).not.toHaveBeenCalled();
    const lasting = run(Array(6).fill(refusal("INTERNAL", undefined, 500)), phone);
    await vi.advanceTimersByTimeAsync(31_000);
    await lasting.started;
    expect(lasting.flow).toHaveBeenCalledTimes(1);
    const lost = run([refusal("AUTH_KEY_UNREGISTERED", undefined, 401)], phone);
    await lost.started;
    expect(lost.flow).toHaveBeenCalledTimes(1);
    const frozen = run([refusal("FROZEN_METHOD_INVALID", undefined, 420)], phone);
    await frozen.started;
    expect(frozen.flow).toHaveBeenCalledTimes(1);
    const token = run([refusal("INTERNAL", undefined, 500)], { botAuthToken: "1:a" });
    await token.started;
    expect(token.bot).toHaveBeenCalledTimes(1);
});

test.each([undefined, 1, 5])("half a minute of trouble at the start is waited out once, with %s attempts for a request", async (requestRetries) => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", { requestRetries, baseLogger: new Logger("none" as never) });
    const refuse = (state: RequestState) => state.reject(refusal("INTERNAL", undefined, 500));
    client._sender = { addStateToQueue: refuse, isConnected: () => true } as unknown as MTProtoSender;
    client._settings.isStarted = true;
    client._connectedDeferred.resolve();
    const flow = vi.spyOn(client, "signInUser").mockResolvedValue(user);
    const started = client.start({ phoneNumber: "+1", phoneCode: closed, onError: () => {} });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(flow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    await started;
    expect(flow).toHaveBeenCalledTimes(1);
});

test("a client stopped at the start asks for nothing", async () => {
    const { client } = signingIn(() => {
        throw refusal("INTERNAL", undefined, 500);
    });
    client._mainConnection.isStarted = true;
    Object.assign(client._sender!, { isConnected: () => true });
    const phoneNumber = vi.fn(async () => "+1");
    const started = expect(client.start({ phoneNumber, phoneCode: closed, onError: () => {} })).rejects.toMatchObject({ errorMessage: "INTERNAL" });
    await vi.advanceTimersByTimeAsync(1500);
    client._destroyed = true;
    await vi.advanceTimersByTimeAsync(1000);
    await started;
    expect(phoneNumber).not.toHaveBeenCalled();
});

test("the password is checked against parameters read after it was entered", async () => {
    const seen: string[] = [];
    const { client, api } = signingIn((request) => {
        seen.push(request.className);
        return request instanceof Api.auth.CheckPassword ? authorization : new Api.account.Password({
            hasPassword: true,
            currentAlgo: new Api.PasswordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow({ salt1: Buffer.alloc(8), salt2: Buffer.alloc(8), g: 3, p: PRIME }),
            srp_B: Buffer.alloc(256, 7),
            srpId: bigInt(1),
            newAlgo: new Api.PasswordKdfAlgoUnknown(),
            newSecureAlgo: new Api.SecurePasswordKdfAlgoUnknown(),
            secureRandom: Buffer.alloc(8),
        });
    });
    const password = async () => {
        seen.push("password");
        return "secret";
    };
    const onError = async (error: Error) => {
        throw error;
    };
    expect(await client.signInWithPassword(api, { password, onError })).toBe(user);
    expect(seen).toEqual(["account.GetPassword", "password", "account.GetPassword", "auth.CheckPassword"]);
});

test("a password step cancelled by its callback is not repeated", async () => {
    const { client, api, failures, onError } = signingIn(() => new Api.account.Password({ hasPassword: true } as ConstructorParameters<typeof Api.account.Password>[0]));
    const password = vi.fn(async (): Promise<string> => {
        throw new Error("AUTH_USER_CANCEL");
    });
    await expect(client.signInWithPassword(api, { password, onError })).rejects.toThrow("AUTH_USER_CANCEL");
    expect([password.mock.calls.length, failures]).toEqual([1, []]);
    password.mockRejectedValue(undefined);
    await expect(client.signInWithPassword(api, { password, onError: async () => true })).rejects.toThrow("AUTH_USER_CANCEL");
});

test("a new account is signed in even if the terms cannot be confirmed", async () => {
    const terms = new Api.help.TermsOfService({ id: new Api.DataJSON({ data: "1" }), text: "", entities: [] });
    const { client, api, failures, onError } = signingIn((request) => {
        if (request instanceof Api.auth.SignIn) return new Api.auth.AuthorizationSignUpRequired({ termsOfService: terms });
        if (request instanceof Api.auth.SignUp) return authorization;
        if (request instanceof Api.help.AcceptTermsOfService) throw refusal("INTERNAL", request);
        return sentCode;
    });
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const params = { phoneNumber: "+1", phoneCode: async () => "1", firstAndLastNames: async (): Promise<[string]> => ["A"], onError };
    expect([await client.signInUser(api, params), failures]).toEqual([user, []]);
});

test("an expired email code asks for the address again", async () => {
    const setUp = new Api.auth.SentCode({ type: new Api.auth.SentCodeTypeSetUpEmailRequired({}), phoneCodeHash: "hash" });
    let expired = true;
    const { client, api, onError } = signingIn((request) => {
        if (request instanceof Api.auth.SignIn) return authorization;
        if (request instanceof Api.account.SendVerifyEmailCode) return new Api.account.SentEmailCode({ emailPattern: "a*", length: 6 });
        if (!(request instanceof Api.account.VerifyEmail)) return setUp;
        if (expired) {
            expired = false;
            throw refusal("EMAIL_VERIFY_EXPIRED", request);
        }
        return new Api.account.EmailVerifiedLogin({ email: "a@b.c", sentCode });
    });
    const emailAddress = vi.fn(async () => "a@b.c");
    const params = { phoneNumber: "+1", phoneCode: async () => "1", emailAddress, emailVerification: async () => "123456", onError };
    expect(await client.signInUser(api, params)).toBe(user);
    expect(emailAddress).toHaveBeenCalledTimes(2);
});

test("a destroyed client ends a sign-in whose steps fail slowly", async () => {
    const { client, api, failures, onError } = signingIn();
    const phoneCode = () => new Promise<string>((_, reject) => setTimeout(() => reject(new Error("closed")), 500));
    const login = expect(client.signInUser(api, { phoneNumber: "+1", phoneCode, onError })).rejects.toThrow("closed");
    await vi.advanceTimersByTimeAsync(700);
    client._destroyed = true;
    await vi.advanceTimersByTimeAsync(500);
    await login;
    expect(failures).toHaveLength(2);
});
