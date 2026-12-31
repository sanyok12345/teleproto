import { expect, test, vi } from "vitest";
import { AuthKey } from "../../../teleproto/crypto/AuthKey";
import { ProxyRejectedError } from "../../../teleproto/errors";
import { FakeServer, knownKey } from "../fakeServer";
import { openSession, outcome, pass, question, refuse, routeTo, serverWithPlainConnections, stopTheClock } from "../openSession";

stopTheClock();

function unreachable(accept: FakeServer["accept"] = refuse) {
    return { server: Object.assign(new FakeServer(), { accept }) };
}

test("with a stored key the first packet asks for salts, the second one takes the request, the header and a ping", async () => {
    const { server, session, told, connecting } = await openSession();
    const asked = session.send(question());
    await pass(10);
    expect([await outcome(connecting), await outcome(asked)]).toEqual(["true", "NearestDc"]);
    expect(server.packets).toEqual([["GetFutureSalts"], ["help.GetNearestDc", "PingDelayDisconnect"]]);
    expect(server.seen("help.GetNearestDc")[0].hasHeader).toBe(true);
    expect(told).toEqual(["connecting", "connect", "state 1"]);
});

test("without a key the exchange and the session share a connection, and the program saves the key", async () => {
    const authKeyCallback = vi.fn();
    const { server, session, dc } = await openSession({ authKeyCallback }, { authKey: new AuthKey(), makesKeys: true });
    const asked = session.send(question());
    await pass(50);
    expect([await outcome(asked), server.dialed.length]).toEqual(["NearestDc", 1]);
    expect(authKeyCallback.mock.calls).toEqual([[dc.authKey, 2]]);
    expect(dc.authKey.getKey()).toEqual(server.keyServer!.keys[0]);
    expect(server.packets[0]).toEqual(["help.GetNearestDc", "GetFutureSalts", "PingDelayDisconnect"]);
});

test.each([["a stored", undefined], ["no", new AuthKey()]])("a session with %s key works over connections that can do no more than in version 1.237", async (_which, authKey) => {
    const { server, session, connecting } = await openSession({}, { server: serverWithPlainConnections(), makesKeys: true, ...(authKey && { authKey }) });
    await pass(50);
    const first = session.send(question());
    await pass(10);
    server.drop();
    const second = session.send(question());
    await pass(1100);
    expect(await Promise.all([connecting, first, second].map(outcome))).toEqual(["true", "NearestDc", "NearestDc"]);
    expect([server.dialed.length, server.open]).toEqual([2, 1]);
});

test("a session waits until the number of its key has been calculated", async () => {
    const authKey = knownKey();
    const { keyId } = authKey;
    authKey.keyId = undefined;
    const { server, connecting } = await openSession({}, { authKey });
    await pass(100);
    expect([server.dialed, await outcome(connecting)]).toEqual([[], "waits"]);
    authKey.keyId = keyId;
    await pass(50);
    expect([server.dialed.length, await outcome(connecting)]).toEqual([1, "true"]);
});

test("connect() waits for a connection that is being made, and tells whether there was one before", async () => {
    const { server, session, connecting } = await openSession();
    const second = session.connect(server.connection());
    await pass(10);
    expect([await outcome(connecting), await outcome(second), await session.connect(server.connection())]).toEqual(["true", "true", false]);
    expect(server.dialed).toHaveLength(1);
});

test("a forced connect() replaces the connection, and the session goes on", async () => {
    const { server, session } = await openSession();
    server.answer = () => undefined;
    const asked = session.send(question());
    await pass(10);
    const again = session.connect(server.connection("10.0.0.2"), true);
    asked.catch(() => {});
    await pass(1100);
    expect([await outcome(again), server.dialed, server.open]).toEqual(["true", ["10.0.0.1:443", "10.0.0.2:443"], 1]);
    expect([server.seen("MsgsStateReq").length, new Set(server.requests.map((seen) => seen.session)).size]).toEqual([1, 1]);
});

test("a session that was stopped connects again as a new one", async () => {
    const { server, session } = await openSession();
    await pass(10);
    await session.disconnect();
    const late = session.send(question());
    void session.connect(server.connection());
    const asked = session.send(question());
    await pass(1100);
    expect([await outcome(late), await outcome(asked)]).toEqual(["Error: Cannot send help.GetNearestDc: sender for dc 2 is disconnected", "NearestDc"]);
    expect(new Set(server.requests.map((seen) => seen.session)).size).toBe(2);
});

test("failed attempts are repeated with growing pauses, and the program hears of each error", async () => {
    const startedAt = Date.now();
    const dialedAt: number[] = [];
    const _errorHandler = vi.fn(async () => {});
    const accept = () => {
        dialedAt.push(Math.floor((Date.now() - startedAt) / 1000));
        refuse();
    };
    const { told } = await openSession({ client: { _errorHandler } as never }, unreachable(accept));
    await pass(50_000);
    expect([dialedAt, _errorHandler.mock.calls.length, told]).toEqual([[0, 1, 4, 8, 16, 32, 48], 7, ["connecting", "state -1"]]);
});

test("every connect() has all its attempts, and fails with the last error", async () => {
    const { server, session, connecting } = await openSession({ retries: 2 }, unreachable());
    await pass(10_000);
    expect([await outcome(connecting), server.dialed.length]).toEqual(["Error: ECONNREFUSED", 3]);
    const again = session.connect(server.connection());
    await pass(5000);
    server.accept = () => {};
    await pass(16_000);
    expect(await outcome(again)).toBe("true");
});

test("the program that handles an error decides when the next attempt is made", async () => {
    let finish = () => {};
    const onAttemptFailed = () => new Promise<void>((resolve) => (finish = resolve));
    const nextConnection = vi.fn(() => server.connection("10.0.0.2"));
    const { server, session, connecting } = await openSession({ onAttemptFailed, nextConnection }, unreachable());
    await pass(60_000);
    expect(server.dialed).toEqual(["10.0.0.1:443"]);
    server.accept = () => {};
    finish();
    await pass(10);
    expect([await outcome(connecting), server.dialed]).toEqual(["true", ["10.0.0.1:443", "10.0.0.2:443"]]);
    server.accept = refuse;
    server.drop();
    await pass(1100);
    await session.disconnect();
    expect(server.open).toBe(0);
});

test("an attempt goes on although the callback for its error fails", async () => {
    const _errorHandler = vi.fn();
    const { server, connecting } = await openSession({ onAttemptFailed: () => refuse(), client: { _errorHandler } as never }, unreachable(() => {
        server.accept = () => {};
        throw new Error("unreachable");
    }));
    await pass(1100);
    expect([await outcome(connecting), _errorHandler.mock.calls.map(([{ message }]) => message)]).toEqual(["true", ["ECONNREFUSED"]]);
});

test("a session that is stopped while the program handles an error does not go on", async () => {
    let finish = () => {};
    const onAttemptFailed = () => new Promise<void>((resolve) => (finish = resolve));
    const nextConnection = vi.fn();
    const { session, connecting } = await openSession({ onAttemptFailed, nextConnection }, unreachable());
    await pass(10);
    await session.disconnect();
    finish();
    await pass(5000);
    expect([await outcome(connecting), nextConnection.mock.calls.length]).toEqual(["Error: Connection attempt cancelled", 0]);
});

test("without another address the session ends, and with it all requests", async () => {
    const nextConnection = () => {
        throw new Error("no address");
    };
    const { session, connecting, told } = await openSession({ nextConnection }, unreachable());
    const asked = session.send(question());
    await pass(1100);
    expect([await outcome(connecting), await outcome(asked), session.userDisconnected]).toEqual(["Error: no address", "Error: no address", true]);
    expect(told.at(-1)).toBe("state 0");
});

test("a proxy that refuses the first connection ends the attempt at once", async () => {
    const { server, connecting } = await openSession({}, unreachable(() => {
        throw new ProxyRejectedError("407");
    }));
    await pass(5000);
    expect([await outcome(connecting), server.dialed.length]).toEqual(["ProxyRejectedError: 407", 1]);
});

test.each([[undefined, 10], [3, 3]])("with a timeout of %s an address has %i seconds to accept the connection", async (connectTimeout, seconds) => {
    const { connecting } = await openSession({ connectTimeout, retries: 0 }, unreachable(() => new Promise(() => {})));
    await pass(seconds * 1000 - 100);
    expect(await outcome(connecting)).toBe("waits");
    await pass(200);
    expect(await outcome(connecting)).toBe(`Error: Connection to 10.0.0.1:443 timed out after ${seconds}s`);
});

test("a server that is slow to answer gets more time after a failure", async () => {
    const { server, session } = await openSession({ client: { _isOnline: () => true } as never });
    server.delayMs = 7000;
    const asked = session.send(question());
    await pass(40_000);
    expect([await outcome(asked), server.dialed.length]).toEqual(["NearestDc", 2]);
});

test("a session goes on over the next connection with an exchange that broke off", async () => {
    const authKeyCallback = vi.fn();
    const { server } = await openSession({ authKeyCallback }, { authKey: new AuthKey(), makesKeys: true });
    const names = () => server.keyServer!.packets.map(({ request }) => request.className);
    server.keyServer!.onAnswer = (answer) => (names().length === 2 ? undefined : answer);
    await pass(12_000);
    expect([names(), server.dialed.length, server.open]).toEqual([["ReqPqMulti", "ReqDHParams", "ReqDHParams", "SetClientDHParams"], 2, 1]);
    expect(authKeyCallback.mock.calls[0][0].getKey()).toEqual(server.keyServer!.keys[0]);
});

test("an address where no key can be made is bad", async () => {
    const { server, session } = await openSession({}, { authKey: new AuthKey(), makesKeys: true });
    const { route, heard } = routeTo(server);
    await session.disconnect();
    server.keyServer!.onAnswer = () => undefined;
    session.connect(route).catch(() => {});
    await pass(12_000);
    expect(heard()).toEqual(["bad"]);
});

test.each([["no route", "no route"], [undefined, "undefined"]])("an attempt that a program's connection ends with %j is a failed one like any other", async (reason, message) => {
    const onAttemptFailed = vi.fn();
    const server = new FakeServer();
    let isRefused = true;
    server.accept = () => (isRefused ? Promise.reject(reason) : undefined);
    const { session } = await openSession({ onAttemptFailed }, { server });
    await pass(10);
    isRefused = false;
    await pass(5000);
    expect([session.isConnected(), onAttemptFailed.mock.calls]).toEqual([true, [[new Error(message)]]]);
});
