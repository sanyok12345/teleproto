import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import type { AuthKey } from "../../../teleproto/crypto/AuthKey";
import type { SessionOptions } from "../../../teleproto/network/session/SessionOptions";
import { transportError } from "../fakeServer";
import { message, openSession, outcome, pass, refusal, stopTheClock } from "../openSession";

stopTheClock();

const STATE = new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 });
const LOST = refusal(400, "ENCRYPTED_MESSAGE_INVALID");
const REFUSED = "AuthKeyUnregisteredError: AUTH_KEY_UNREGISTERED";

/** A question that only somebody with a login can ask. */
const question = () => new Api.updates.GetState();
const answers = (request: unknown) => (request instanceof Api.updates.GetState ? STATE : undefined);

async function running(options: Partial<SessionOptions> = {}) {
    const opened = await openSession(options, { makesKeys: true });
    const { server, session } = opened;
    server.answer = answers;
    await pass(100);
    const ask = async (ms = 1100) => {
        const asked = session.send(question());
        asked.catch(() => {});
        await pass(ms);
        return outcome(asked);
    };
    const fault = { isOver: false };
    /** From now on the server neither knows the key nor lets another one be bound to it. */
    const loseKey = () => {
        const { answer } = server;
        server.keys.delete([...server.keys.keys()][0]);
        server.answer = (request, msgId) => (!fault.isOver && request instanceof Api.auth.BindTempAuthKey ? LOST : answer(request, msgId));
        server.drop(transportError(-404));
    };
    return { ...opened, ask, fault, loseKey };
}

test("a saved key that the server has lost is given up at the first refused binding", async () => {
    const authKeyCallback = vi.fn();
    const { server, session, dc, ask, loseKey, told } = await running({ authKeyCallback });
    const { authKey, authKey: { keyId } } = dc;
    loseKey();
    told.length = 0;
    expect(await ask()).toBe("updates.State");
    expect(server.keyServer!.inner.map(({ className }) => className)).toEqual(["PQInnerDataTempDc", "PQInnerDataDc"]);
    expect(authKeyCallback.mock.calls).toEqual([[undefined, 2], [authKey, 2]]);
    expect([session.authKey === authKey, `${authKey.keyId}` === `${keyId}`, told]).toEqual([true, false, ["disconnect", "state -1", "reconnecting", "state 0", "connect", "state 1"]]);
});

test("a lost key is given up although the server greets the session of the temporary key", async () => {
    const { server, session, ask, loseKey } = await running();
    loseKey();
    const { answer } = server;
    server.answer = (request, msgId) => {
        if (request instanceof Api.auth.BindTempAuthKey) server.tell(new Api.NewSessionCreated({ firstMsgId: msgId, uniqueId: bigInt(1), serverSalt: bigInt(1) }));
        return answer(request, msgId);
    };
    expect([await ask(), session.isConnected()]).toEqual(["updates.State", true]);
});

test("a login that worked today is kept while the server refuses it, but nobody waits for it", async () => {
    const [authKeyCallback, onTemporaryKey] = [vi.fn(), vi.fn()];
    const { server, dc, ask, fault, loseKey, told } = await running({ authKeyCallback, onTemporaryKey });
    const { keyId } = dc.authKey;
    expect(await ask()).toBe("updates.State");
    loseKey();
    expect(await ask()).toBe(REFUSED);
    await pass(600_000);
    expect(await ask(10)).toBe(REFUSED);
    expect([new Set(server.seen("auth.BindTempAuthKey").map((seen) => seen.keyId)).size, told.filter((event) => event === "state 0").length]).toEqual([1, 1]);
    fault.isOver = true;
    await pass(17_000);
    expect(await ask(10)).toBe("updates.State");
    expect([authKeyCallback.mock.calls.length, dc.authKey.keyId === keyId, onTemporaryKey.mock.calls.map(([, wasRefused]) => wasRefused)]).toEqual([0, true, [true]]);
});

test.each([
    ["an update", new Api.UpdatesTooLong()],
    ["the news of a new session", new Api.NewSessionCreated({ firstMsgId: bigInt(1), uniqueId: bigInt(1), serverSalt: bigInt(1) })],
])("%s proves that a login works as well as an answer", async (_what, news) => {
    const { server, ask, loseKey } = await running();
    server.push(news.getBytes());
    await pass(10);
    loseKey();
    expect(await ask()).toBe(REFUSED);
});

test("the requests of a login that is refused fail together", async () => {
    const { server, session, ask, loseKey } = await running();
    await ask();
    server.answer = () => undefined;
    const waiting = [session.send(question()), session.send(message("1"))];
    await pass(10);
    loseKey();
    waiting.push(session.send(question()));
    await pass(1100);
    expect(await Promise.all(waiting.map(outcome))).toEqual([REFUSED, REFUSED, REFUSED]);
});

test.each<[string, string, (session: Awaited<ReturnType<typeof running>>) => unknown]>([
    ["connecting again", "waits", ({ session, server }) => session.connect(server.connection()).catch(() => {})],
    ["signing in", REFUSED, ({ session }) => session.send(new Api.auth.ExportLoginToken({ apiId: 1, apiHash: "hash", exceptIds: [] })).catch(() => {})],
    ["asking for something that needs no login", REFUSED, ({ session }) => session.send(new Api.help.GetCountriesList({ langCode: "", hash: 0 })).catch(() => {})],
])("%s gives up a login that the server refuses", async (_what, nextRequest, act) => {
    const opened = await running();
    const { dc, told, ask, loseKey } = opened;
    const { keyId } = dc.authKey;
    await ask();
    loseKey();
    expect(await ask()).toBe(REFUSED);
    act(opened);
    expect(await ask(10)).toBe(nextRequest);
    await pass(17_000);
    expect([await ask(), `${dc.authKey.keyId}` === `${keyId}`]).toEqual(["updates.State", false]);
    expect(told.filter((event) => event === "state 0").length).toBeLessThanOrEqual(2);
});

test("elsewhere a lost key ends the session, and another one may take over its requests", async () => {
    const onConnectionBreak = vi.fn();
    const { session, ask, loseKey } = await running({ isMainSender: false, onConnectionBreak });
    await ask();
    loseKey();
    expect([await ask(), session.lifecycle, onConnectionBreak.mock.calls]).toEqual([
        "SessionReplacedError: The login at dc 2 is lost: the server does not know the key",
        "dead",
        [[2, "auth-broken"]],
    ]);
});

test("a login refused elsewhere ends the session: the refused request may be repeated, the others go to the next one", async () => {
    const onConnectionBreak = vi.fn();
    const { server, session } = await running({ isMainSender: false, onConnectionBreak });
    server.answer = (request) => (request instanceof Api.updates.GetState ? refusal(401, "SESSION_REVOKED") : undefined);
    const outcomes = [session.send(message("1")), session.send(question())].map((request) => request.catch((error) => error));
    await pass(10);
    const [other, refused] = await Promise.all(outcomes);
    expect([refused.errorMessage, refused.isTemporary, other.constructor.name]).toEqual(["SESSION_REVOKED", true, "SessionReplacedError"]);
    expect(onConnectionBreak.mock.calls).toEqual([[2, "auth-broken"]]);
});

test.each([
    ["at home", "AUTH_KEY_UNREGISTERED", { isMainSender: true }],
    ["at home by a session for files", "AUTH_KEY_UNREGISTERED", { isMainSender: false, isHome: () => true }],
    ["as a step of the sign-in", "SESSION_PASSWORD_NEEDED", { isMainSender: false }],
])("a 401 %s is only given to the request", async (_where, text, options) => {
    const { server, session, ask } = await running(options);
    server.answer = () => refusal(401, text);
    expect([await ask(10), session.isConnected(), server.dialed.length]).toEqual([expect.stringContaining(text), true, 1]);
});

/** A store that takes its time to delete a key. */
function slowStore() {
    const log: string[] = [];
    let finish = () => {};
    const authKeyCallback = async (key?: AuthKey) => {
        const what = key ? "save" : "delete";
        log.push(`${what} begins`);
        if (!key) await new Promise<void>((resolve) => (finish = resolve));
        log.push(`${what} ends`);
    };
    return { log, authKeyCallback, finish: () => finish() };
}

test("a line that dies while a slow store deletes the lost key does not hurry the session", async () => {
    const store = slowStore();
    const { server, session, loseKey, told } = await running({ authKeyCallback: store.authKeyCallback });
    loseKey();
    const asked = session.send(question());
    while (!store.log.length) await pass(10);
    expect(server.open).toBe(0);
    server.drop();
    await pass(3000);
    expect(server.dialed).toHaveLength(2);
    store.finish();
    await pass(3000);
    expect([server.dialed.length, await outcome(asked), store.log]).toEqual([3, "updates.State", ["delete begins", "delete ends", "save begins", "save ends"]]);
    expect(told).toEqual(["connecting", "connect", "state 1", "disconnect", "state -1", "reconnecting", "state 0", "connect", "state 1"]);
});

test("a slow store cannot finish the deletion of a lost key after the new one was saved", async () => {
    const store = slowStore();
    const { server, session, loseKey } = await running({ authKeyCallback: store.authKeyCallback });
    loseKey();
    while (!store.log.length) await pass(10);
    await session.disconnect();
    const connecting = session.connect(server.connection());
    await pass(10_000);
    expect([server.keyServer!.keys.length, store.log]).toEqual([2, ["delete begins"]]);
    store.finish();
    await pass(2000);
    expect([await outcome(connecting), store.log]).toEqual(["true", ["delete begins", "delete ends", "save begins", "save ends"]]);
});

test("a store that fails does not end the session", async () => {
    const authKeyCallback = vi.fn().mockRejectedValueOnce(new Error("EROFS")).mockResolvedValue(undefined);
    const { session, ask, loseKey } = await running({ authKeyCallback });
    loseKey();
    expect([await ask(3000), session.isConnected()]).toEqual(["updates.State", true]);
});
