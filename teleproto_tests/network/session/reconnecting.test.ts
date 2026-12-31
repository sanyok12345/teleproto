import { expect, test, vi } from "vitest";
import { Api } from "../../../teleproto";
import { ProxyRejectedError } from "../../../teleproto/errors";
import { AttemptLimits } from "../../../teleproto/network/session/connecting/AttemptLimits";
import { rpcResult, transportError, type FakeServer } from "../fakeServer";
import { answersQuestions, knownSalts, logger, nearest, openSession, outcome, pass, question, refuse, routeTo, stopTheClock } from "../openSession";

stopTheClock();

const silence = () => undefined;
const FLOOD = transportError(-429);

/** A session whose request is on its way and not answered. */
async function waiting(...[options, setting]: Parameters<typeof openSession>) {
    const opened = await openSession(options, { salts: knownSalts(), ...setting });
    opened.server.answer = silence;
    await pass(10);
    const asked = opened.session.send(question());
    await pass(10);
    opened.server.forgetWhatWasSeen();
    return { ...opened, asked };
}

const sentAgain = (server: FakeServer) => server.seen("help.GetNearestDc").length;

test("the server is asked about the requests on their way, and gets the lost ones again", async () => {
    const { server, asked } = await waiting();
    server.answer = answersQuestions;
    server.drop();
    await pass(1100);
    expect(server.packets).toEqual([["MsgsStateReq", "PingDelayDisconnect"], ["help.GetNearestDc"]]);
    expect(await outcome(asked)).toBe("NearestDc");
});

test("an address is good with every packet, and bad when its connection is lost, not when it is replaced", async () => {
    const { server, session } = await waiting();
    const { route, heard } = routeTo(server);
    await session.disconnect();
    void session.connect(route);
    await pass(10);
    const seen = [heard()];
    server.push(new Api.UpdatesTooLong().getBytes());
    await pass(5);
    seen.push(heard());
    session.reconnect();
    await pass(1100);
    seen.push(heard());
    server.isSilent = true;
    server.drop();
    await pass(5);
    expect([...seen, heard()]).toEqual([["good"], ["good"], ["good"], ["bad"]]);
});

test("a request the server has received is not sent again", async () => {
    const { server, asked } = await waiting();
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.MsgsStateReq)) return undefined;
        server.tell(new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.from([4]) }));
        return new Promise(() => {});
    };
    server.drop();
    await pass(1100);
    const [{ request }] = server.seen("MsgsStateReq");
    expect(await outcome(asked)).toBe("waits");
    server.push(rpcResult(request.msgIds[0], nearest().getBytes()));
    await pass(10);
    expect([await outcome(asked), sentAgain(server)]).toEqual(["NearestDc", 0]);
});

test("nobody asks about a request that was confirmed, and new ones share the first packet", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    server.answer = silence;
    const requests = [question(), new Api.help.GetConfig(), new Api.help.GetAppConfig({ hash: 0 })].map((request) => () => void session.send(request as Api.AnyRequest).catch(() => {}));
    requests[0]();
    requests[1]();
    await pass(10);
    const [confirmed, unknown] = server.requests;
    server.tell(new Api.MsgsAck({ msgIds: [confirmed.msgId] }));
    await pass(5);
    server.drop();
    requests[2]();
    server.forgetWhatWasSeen();
    await pass(1100);
    expect(server.packets[0]).toEqual(["help.GetAppConfig", "MsgsStateReq", "PingDelayDisconnect"]);
    expect(server.seen("MsgsStateReq")[0].request.msgIds.map(String)).toEqual([`${unknown.msgId}`]);
});

test("a request that was sent again is asked about, whatever happened to it before", async () => {
    const { server } = await waiting();
    const seen: string[] = [];
    server.answer = (request, msgId) => {
        if (request instanceof Api.help.GetNearestDc) seen.push(`${msgId}`);
        return undefined;
    };
    server.drop();
    await pass(1100);
    server.tell(new Api.MsgsAck({ msgIds: [server.seen("help.GetNearestDc")[0].msgId] }));
    server.push(new Api.NewSessionCreated({ firstMsgId: server.seen("help.GetNearestDc")[0].msgId.plus(1000), uniqueId: 1 as never, serverSalt: 0 as never }).getBytes());
    await pass(10);
    expect(seen).toHaveLength(2);
    server.forgetWhatWasSeen();
    server.drop();
    await pass(5000);
    expect(server.seen("MsgsStateReq")[0].request.msgIds.map(String)).toEqual([seen[1]]);
});

test("a request whose packet could not be written is asked about before it is sent again", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    await pass(10);
    server.forgetWhatWasSeen();
    vi.spyOn(session.connection!, "send").mockRejectedValueOnce(new Error("EPIPE"));
    const asked = session.send(question());
    await pass(1100);
    expect([server.packets, await outcome(asked)]).toEqual([[["MsgsStateReq", "PingDelayDisconnect"], ["help.GetNearestDc"]], "NearestDc"]);
});

test("requests on a connection refused for flood are sent again after a second, without a question", async () => {
    const { server, asked } = await waiting({ client: { _isOnline: () => true } as never });
    server.answer = answersQuestions;
    server.drop(FLOOD);
    await pass(990);
    expect([server.dialed.length, sentAgain(server)]).toEqual([0, 0]);
    await pass(100);
    expect([server.packets[0], await outcome(asked)]).toEqual([["help.GetNearestDc", "PingDelayDisconnect"], "NearestDc"]);
    expect(server.names()).not.toContain("MsgsStateReq");
});

test("a request refused for flood pauses for 1, 2, 4 ... 64 seconds, as long as it takes", async () => {
    const limits = new AttemptLimits();
    vi.spyOn(limits, "pause").mockReturnValue(0);
    const { server, asked } = await waiting({ limits });
    const pauses: number[] = [];
    for (let i = 0; i < 8; i++) {
        const [startedAt, before] = [Date.now(), sentAgain(server)];
        server.drop(FLOOD);
        while (sentAgain(server) === before) await pass(100);
        pauses.push(Math.round((Date.now() - startedAt) / 1000));
    }
    expect(pauses).toEqual([1, 2, 4, 8, 16, 32, 64, 64]);
    server.push(rpcResult(server.seen("help.GetNearestDc").at(-1)!.msgId, nearest().getBytes()));
    await pass(10);
    expect(await outcome(asked)).toBe("NearestDc");
});

test("a request ends the long pause before the next attempt", async () => {
    const { server, session } = await openSession();
    await pass(11_000);
    server.accept = refuse;
    server.drop();
    await pass(33_000);
    server.accept = () => {};
    server.forgetWhatWasSeen();
    await pass(2000);
    expect(server.dialed).toEqual([]);
    const asked = session.send(question());
    await pass(100);
    expect([await outcome(asked), server.dialed.length]).toEqual(["NearestDc", 1]);
});

test("an account that comes online during an outage does not wait for the pause either", async () => {
    let isOnline = false;
    const { server, session } = await openSession({ client: { _isOnline: () => isOnline } as never });
    server.accept = refuse;
    server.drop();
    await pass(33_000);
    server.accept = () => {};
    isOnline = true;
    session.wake();
    await pass(10);
    expect(session.isConnected()).toBe(true);
});

test("a clock that is set back does not lengthen the pause before the next attempt", async () => {
    const { server, session } = await openSession();
    server.accept = refuse;
    server.drop();
    await pass(10_000);
    server.accept = () => {};
    vi.setSystemTime(Date.now() - 3_600_000);
    await pass(17_000);
    expect(session.isConnected()).toBe(true);
});

test("the program hears that the session is back after the first answer over the new connection", async () => {
    const autoReconnectCallback = vi.fn();
    const { server } = await openSession({ autoReconnectCallback });
    await pass(10);
    server.isSilent = true;
    server.drop();
    await pass(1100);
    expect([server.dialed.length, autoReconnectCallback.mock.calls.length]).toEqual([2, 0]);
    server.isSilent = false;
    server.push(new Api.UpdatesTooLong().getBytes());
    await pass(10);
    expect(autoReconnectCallback).toHaveBeenCalledTimes(1);
});

test.each([17, 32, 64])("a session that must not reconnect still gets over a message refused with code %i", async (errorCode) => {
    const { server, session, asked } = await waiting({ autoReconnect: false });
    server.answer = answersQuestions;
    server.tell(new Api.BadMsgNotification({ badMsgId: session["parts"].book.oldest!.sending!.msgId as never, badMsgSeqno: 1, errorCode }));
    await pass(1100);
    expect([await outcome(asked), session.lifecycle]).toEqual(["NearestDc", "connected"]);
    server.drop();
    await pass(10);
    expect(session.lifecycle).toBe("dead");
});

test("thousands of requests that were made during an outage share few packets after it", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    server.accept = refuse;
    server.drop();
    await pass(10);
    const asked = Promise.all(Array.from({ length: 5000 }, () => session.send(question())));
    server.accept = () => {};
    server.forgetWhatWasSeen();
    await pass(20_000);
    expect([(await asked).length, server.packets.length <= 14]).toEqual([5000, true]);
});

test("a session that must not reconnect ends with its connection, but not for a fault or a renewal", async () => {
    const onConnectionBreak = vi.fn();
    const { server, session } = await openSession({ autoReconnect: false, isMainSender: false, onConnectionBreak });
    await pass(10);
    server.push(new Api.UpdatesTooLong().getBytes(), server.nextId().minus(1));
    await pass(1100);
    session.reconnect();
    await pass(3000);
    const asked = session.send(question());
    await pass(10);
    expect([server.dialed.length, session.lifecycle, await outcome(asked)]).toEqual([3, "connected", "NearestDc"]);
    server.drop();
    await pass(10);
    expect([session.lifecycle, onConnectionBreak.mock.calls]).toEqual(["dead", [[2, "disconnected"]]]);
});

test("the program limits how often a lost connection is replaced", async () => {
    const { server, session, told } = await openSession({ reconnectRetries: 2 });
    await pass(10);
    server.accept = refuse;
    server.drop();
    const asked = session.send(question());
    await pass(10_000);
    expect([session.lifecycle, server.dialed.length, await outcome(asked), told.at(-1)]).toEqual(["dead", 3, "Error: ECONNREFUSED", "state 0"]);
});

test("a running session outlives refusals of its proxy, but not six in a row", async () => {
    const { server, session } = await openSession();
    await pass(1000);
    const rejected = () => {
        throw new ProxyRejectedError("407");
    };
    server.accept = rejected;
    server.drop();
    await pass(10_000);
    server.accept = () => {};
    await pass(10_000);
    expect(session.isConnected()).toBe(true);
    server.accept = rejected;
    server.drop();
    server.forgetWhatWasSeen();
    const asked = session.send(question());
    await pass(30_000);
    expect([session.lifecycle, server.dialed.length, await outcome(asked)]).toEqual(["dead", 6, "ProxyRejectedError: 407"]);
});

test("the log says why a connection has ended", async () => {
    const info = vi.spyOn(logger, "info");
    const { server, session } = await openSession();
    await pass(10);
    for (const error of [new Error("cut"), transportError(-429)]) {
        server.drop(error);
        await pass(10_000);
    }
    session.reconnect();
    await pass(10_000);
    await session.disconnect();
    expect(info.mock.calls.flat()).toEqual([
        "Connection to dc 2 via 10.0.0.1:443 closed (lost: Error: cut)",
        "Connection to dc 2 via 10.0.0.1:443 closed (flood: Error: Invalid response buffer (HTTP code 429))",
        "Connection to dc 2 via 10.0.0.1:443 closed (restart)",
    ]);
});
