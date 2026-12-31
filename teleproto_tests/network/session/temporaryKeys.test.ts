import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { AuthKey } from "../../../teleproto/crypto/AuthKey";
import type { SessionOptions } from "../../../teleproto/network/session/SessionOptions";
import { FakeServer, rpcResult, transportError, yes } from "../fakeServer";
import { answersQuestions, NOW, openSession, outcome, pass, question, refusal, stopTheClock } from "../openSession";

stopTheClock();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FILES = { isMainSender: false, prefersTemporaryKeys: true, purpose: "download" } as const;

const bindings = (server: FakeServer) => server.seen("auth.BindTempAuthKey");
const keyIds = (server: FakeServer, name: string) => server.seen(name).map(({ keyId }) => keyId);
const kindsOfKeys = (server: FakeServer) => server.keyServer!.inner.map(({ className }) => className);
const sessions = (server: FakeServer) => new Set(server.requests.map(({ session }) => session)).size;

async function running(options: Partial<SessionOptions> = {}) {
    const opened = await openSession(options, { makesKeys: true });
    const { server, session } = opened;
    await pass(100);
    const ask = async (ms = 1100) => {
        const asked = session.send(question());
        asked.catch(() => {});
        await pass(ms);
        return outcome(asked);
    };
    /** From now on the server does not know the key that it knew first. */
    const forgetKey = () => {
        server.keys.delete([...server.keys.keys()][0]);
        server.drop(transportError(-404));
    };
    return { ...opened, ask, forgetKey };
}

test("a refused key gets a temporary one bound to it, and the session goes on with that", async () => {
    const onTemporaryKey = vi.fn();
    const { server, session, dc, ask, forgetKey } = await running({ onTemporaryKey });
    expect(await ask()).toBe("NearestDc");
    forgetKey();
    expect(await ask()).toBe("NearestDc");
    const [binding] = bindings(server);
    const { expiresIn, dc: center } = server.keyServer!.inner[0] as Api.PQInnerDataTempDc;
    expect([kindsOfKeys(server), center, expiresIn >= 23 * 3600 && expiresIn <= 24 * 3600]).toEqual([["PQInnerDataTempDc"], 2, true]);
    expect([binding.hasHeader, `${binding.request.permAuthKeyId}`, Math.abs(binding.request.expiresAt - NOW - expiresIn) <= 3]).toEqual([true, `${dc.authKey.keyId}`, true]);
    expect([sessions(server), keyIds(server, "help.GetNearestDc").at(-1) === binding.keyId]).toEqual([1, true]);
    expect([onTemporaryKey.mock.calls.length, onTemporaryKey.mock.calls[0][1], session.isConnected()]).toEqual([1, false, true]);
});

test("the first packet under a temporary key binds it, together with a ping and the question for salts", async () => {
    const { server, forgetKey, session } = await running();
    forgetKey();
    session.send(question()).catch(() => {});
    server.forgetWhatWasSeen();
    await pass(1100);
    expect(server.packets).toEqual([["auth.BindTempAuthKey", "GetFutureSalts", "PingDelayDisconnect"], ["help.GetNearestDc", "MsgsAck"]]);
});

test("requests on their way are asked about when the key changes, not repeated", async () => {
    const { server, session, forgetKey } = await running();
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.MsgsStateReq)) return undefined;
        server.tell(new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.from([4]) }));
        server.push(rpcResult(request.msgIds[0], answersQuestions(question())!.getBytes()));
        return new Promise(() => {});
    };
    const asked = session.send(question());
    await pass(100);
    forgetKey();
    await pass(1100);
    expect([await outcome(asked), server.seen("help.GetNearestDc").length]).toEqual(["NearestDc", 1]);
});

test("a new key is bound also while as many requests as allowed are on their way", async () => {
    const { server, session, forgetKey } = await running();
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.MsgsStateReq)) return undefined;
        server.tell(new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.alloc(request.msgIds.length, 4) }));
        return new Promise(() => {});
    };
    const asked = Array.from({ length: 1500 }, () => session.send(question()));
    for (const request of asked) request.catch(() => {});
    await pass(100);
    expect(server.seen("help.GetNearestDc").length).toBe(1024);
    forgetKey();
    await pass(1100);
    expect([bindings(server).length, session.isConnected()]).toEqual([1, true]);
});

test("a refused temporary key is replaced alone", async () => {
    const { server, ask, forgetKey } = await running();
    forgetKey();
    await ask();
    server.keys.clear();
    server.drop(transportError(-404));
    expect(await ask()).toBe("NearestDc");
    expect([new Set(keyIds(server, "auth.BindTempAuthKey")).size, kindsOfKeys(server)]).toEqual([2, ["PQInnerDataTempDc", "PQInnerDataTempDc"]]);
});

test("a temporary key without its permanent one is given up, and the request comes again after a second", async () => {
    const { server, session, ask, forgetKey } = await running();
    forgetKey();
    await ask();
    let isRefused = false;
    server.answer = (request) => {
        if (isRefused || !(request instanceof Api.help.GetNearestDc)) return answersQuestions(request);
        isRefused = true;
        return refusal(401, "AUTH_KEY_PERM_EMPTY");
    };
    expect([await ask(2100), bindings(server).length, session.isConnected()]).toEqual(["NearestDc", 2, true]);
});

test("a session for files at home whose temporary key is not signed in makes another one, and its request may be repeated", async () => {
    const { server, session, dc, ask } = await running({ ...FILES, isHome: () => true });
    server.answer = (request) => (request instanceof Api.help.GetNearestDc && bindings(server).length === 1 ? refusal(401, "AUTH_KEY_UNREGISTERED") : answersQuestions(request));
    const refused = session.send(question()).catch((error) => error);
    await pass(1100);
    expect(await refused).toMatchObject({ errorMessage: "AUTH_KEY_UNREGISTERED", isTemporary: true });
    expect([await ask(), bindings(server).length, dc.authorized, session.isConnected()]).toEqual(["NearestDc", 2, true, true]);
});

test("the error about a missing permanent key is given to the request if there is no temporary one", async () => {
    const { server, session, ask } = await running();
    server.answer = () => refusal(401, "AUTH_KEY_PERM_EMPTY");
    expect([await ask(), session.isConnected()]).toEqual([expect.stringContaining("AUTH_KEY_PERM_EMPTY"), true]);
});

test("the binding is asked about after a broken connection, and made anew only if the server did not get it", async () => {
    for (const [status, count] of [[4, 1], [1, 2]] as const) {
        const { server, ask, forgetKey } = await running();
        let isBroken = false;
        server.answer = (request, msgId) => {
            if (request instanceof Api.MsgsStateReq) {
                const [{ msgId: bindingId }] = bindings(server);
                server.tell(new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.from(request.msgIds.map((id) => (id.eq(bindingId) ? status : 1))) }));
                if (status === 4) server.push(rpcResult(bindingId, yes.getBytes()));
                return new Promise(() => {});
            }
            if (isBroken || !(request instanceof Api.auth.BindTempAuthKey)) return answersQuestions(request);
            isBroken = true;
            server.drop();
            return new Promise(() => {});
        };
        forgetKey();
        expect([await ask(3000), bindings(server).length, server.keyServer!.keys.length]).toEqual(["NearestDc", count, 1]);
    }
});

test("a binding that came with a wrong salt is made anew with the same key", async () => {
    const { server, ask, forgetKey } = await running();
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.auth.BindTempAuthKey) || bindings(server).length > 1) return answersQuestions(request);
        server.tell(new Api.BadServerSalt({ badMsgId: msgId, badMsgSeqno: 1, errorCode: 48, newServerSalt: bigInt(5) }));
        return new Promise(() => {});
    };
    forgetKey();
    expect(await ask()).toBe("NearestDc");
    const [first, second] = bindings(server);
    expect([first.keyId === second.keyId, first.msgId.eq(second.msgId)]).toEqual([true, false]);
});

test.each([
    [500, "INTERNAL_ERROR"],
    [400, "CONNECTION_NOT_INITED"],
    [401, "AUTH_KEY_PERM_EMPTY"],
    [401, "AUTH_KEY_UNREGISTERED"],
])("a binding that ends with %i %s only costs the connection", async (code, text) => {
    const { server, dc, ask, forgetKey } = await running();
    let refusals = 2;
    server.answer = (request) => (request instanceof Api.auth.BindTempAuthKey && refusals-- > 0 ? refusal(code, text) : answersQuestions(request));
    forgetKey();
    expect([await ask(5000), new Set(keyIds(server, "auth.BindTempAuthKey")).size, bindings(server).length, dc.authorized]).toEqual(["NearestDc", 1, 3, true]);
});

test("a line that breaks while a key is bound is a failed attempt and not a lost connection", async () => {
    const onAttemptFailed = vi.fn();
    const { server, session, connecting } = await openSession({ ...FILES, autoReconnect: false, onAttemptFailed }, { makesKeys: true });
    server.answer = (request) => {
        if (!(request instanceof Api.auth.BindTempAuthKey)) return undefined;
        server.answer = answersQuestions;
        server.drop();
        return undefined;
    };
    await pass(5000);
    expect([await outcome(connecting), session.lifecycle, onAttemptFailed.mock.calls.length]).toEqual(["true", "connected", 1]);
});

test("a server that takes no more connections slows down also the ones that bind a key", async () => {
    const { server, session, forgetKey } = await running({ client: { _isOnline: () => true } as never });
    session.send(question()).catch(() => {});
    server.answer = (request) => {
        if (request instanceof Api.auth.BindTempAuthKey) server.drop(transportError(-429));
        return undefined;
    };
    forgetKey();
    await pass(10);
    const dialsWithin = async (ms: number) => {
        const before = server.dialed.length;
        await pass(ms);
        return server.dialed.length - before;
    };
    expect([await dialsWithin(980), await dialsWithin(2900), await dialsWithin(3900)]).toEqual([0, 1, 1]);
});

test("a temporary key is replaced an hour before its end while it goes on working", async () => {
    const { server, ask } = await running(FILES);
    const [first] = keyIds(server, "auth.BindTempAuthKey");
    let release = () => {};
    server.keyServer!.onAnswer = (answer, request) => (request instanceof Api.ReqDHParams ? new Promise((resolve) => (release = () => resolve(answer))) : answer);
    const dialed = server.dialed.length;
    await pass(22 * HOUR - 1000);
    expect(server.dialed).toHaveLength(dialed);
    while (server.dialed.length === dialed) await pass(5000);
    expect([await ask(100), keyIds(server, "help.GetNearestDc").at(-1) === first]).toEqual(["NearestDc", true]);
    release();
    await pass(1100);
    expect([await ask(100), server.dialed.length - dialed]).toEqual(["NearestDc", 1]);
    const [, second] = keyIds(server, "auth.BindTempAuthKey");
    expect([keyIds(server, "help.GetNearestDc").at(-1) === second, second === first, bindings(server).length, sessions(server)]).toEqual([true, false, 2, 1]);
    expect(server.keyServer!.inner.map((inner) => (inner as Api.PQInnerDataTempDc).dc)).toEqual([-2, -2]);
    server.keyServer!.onAnswer = (answer) => answer;
    await pass(23 * HOUR + 2 * MINUTE);
    expect([bindings(server).length, sessions(server)]).toEqual([3, 1]);
});

test("the key of the last session is used at once by the next one, with its salts", async () => {
    const { server, session, ask } = await running(FILES);
    await ask();
    await session.disconnect();
    server.forgetWhatWasSeen();
    void session.connect(server.connection());
    const asked = session.send(question());
    await pass(1100);
    expect([await outcome(asked), server.packets[0], server.keyServer!.keys.length]).toEqual(["NearestDc", ["help.GetNearestDc", "PingDelayDisconnect"], 1]);
});

test("where temporary keys are wanted from the start a refused binding leads to a check of the permanent key", async () => {
    const { server, session, dc, ask } = await running(FILES);
    const permanentId = [...server.keys.keys()][0];
    server.keys.delete(bindings(server)[0].keyId);
    let refusals = 1;
    server.answer = (request) => (request instanceof Api.auth.BindTempAuthKey && refusals-- > 0 ? refusal(400, "ENCRYPTED_MESSAGE_INVALID") : answersQuestions(request));
    server.drop(transportError(-404));
    expect(await ask(3000)).toBe("NearestDc");
    expect([keyIds(server, "help.GetNearestDc").map((id) => id === permanentId), bindings(server).length]).toEqual([[true, false], 3]);
    server.keys.clear();
    server.answer = (request) => (request instanceof Api.auth.BindTempAuthKey ? refusal(400, "ENCRYPTED_MESSAGE_INVALID") : undefined);
    server.drop(transportError(-404));
    expect([await ask(5000), session.lifecycle, !!dc.authKey.getKey()]).toEqual([expect.stringMatching(/^SessionReplacedError: The login at dc 2 is lost/), "dead", true]);
});

test.each([
    ["for files that are loaded", "download", false, [2, -2]],
    ["for files that are sent", "upload", false, [2, 2]],
    ["at a test server", "download", true, [10_002, -10_002]],
] as const)("keys %s name the data center where they will be used", async (_where, purpose, testServers, numbers) => {
    const server = new FakeServer();
    const connection = server.connection.bind(server);
    server.connection = (...address) => Object.assign(connection(...address), { testServers });
    await openSession({ ...FILES, purpose }, { server, authKey: new AuthKey(), makesKeys: true });
    await pass(1100);
    expect(server.keyServer!.inner.map((inner) => (inner as Api.PQInnerDataDc).dc)).toEqual(numbers);
});

test("both keys are made if none is there, over one connection", async () => {
    const { server, session } = await openSession(FILES, { authKey: new AuthKey(), makesKeys: true });
    const asked = session.send(question());
    await pass(1100);
    expect([await outcome(asked), kindsOfKeys(server), server.dialed.length, bindings(server).length]).toEqual(["NearestDc", ["PQInnerDataDc", "PQInnerDataTempDc"], 1, 1]);
});

test("a key for a content server is temporary, stands alone and is given up at the first refusal", async () => {
    const onConnectionBreak = vi.fn();
    const { server, session } = await openSession({ purpose: "content", isMainSender: false, dcId: 203, onConnectionBreak }, { authKey: new AuthKey(), makesKeys: true });
    const asked = session.send(question());
    await pass(100);
    expect([await outcome(asked), kindsOfKeys(server), bindings(server).length]).toEqual(["NearestDc", ["PQInnerDataTempDc"], 0]);
    server.drop(transportError(-404));
    await pass(10);
    expect([onConnectionBreak.mock.calls, session.lifecycle]).toEqual([[[203, "auth-broken"]], "dead"]);
});
