import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { FakeServer, futureSalt } from "../fakeServer";
import { answersQuestions, knownSalts, NOW, openSession, outcome, pass, question, stopTheClock } from "../openSession";

stopTheClock();

const withoutSalts = (): FakeServer => Object.assign(new FakeServer(), { offeredSalts: () => [] });
const wrongSalt = (badMsgId: bigInt.BigInteger, salt: number) => new Api.BadServerSalt({ badMsgId, badMsgSeqno: 0, errorCode: 48, newServerSalt: bigInt(salt) });
const saltsOf = (server: FakeServer, name: string) => server.seen(name).map(({ salt }) => salt);

test("requests and pings wait until the server has told its salts", async () => {
    const server = withoutSalts();
    const { session } = await openSession({}, { server });
    void session.send(question());
    await pass(10);
    expect([server.names(), server.requests[0].request.num]).toEqual([["GetFutureSalts"], 64]);
    server.tell(new Api.FutureSalts({ reqMsgId: server.requests[0].msgId, now: NOW, salts: [futureSalt(5, NOW - 1, NOW + 5000), futureSalt(6, NOW + 1800, NOW + 5400)] }));
    await pass(10);
    expect([server.packets.slice(1), server.salts.slice(1)]).toEqual([[["help.GetNearestDc", "PingDelayDisconnect"]], [5n]]);
});

test("a wrong salt is replaced, the refused container goes again with the right one", async () => {
    const { server, session } = await openSession({}, { server: withoutSalts(), salts: knownSalts() });
    server.answer = () => undefined;
    const asked = [session.send(question()), session.send(question())];
    await pass(10);
    server.answer = answersQuestions;
    server.tell(wrongSalt(server.requests[0].container!, 77));
    await pass(10);
    expect([await Promise.all(asked.map(outcome)), saltsOf(server, "help.GetNearestDc"), server.dialed.length]).toEqual([["NearestDc", "NearestDc"], [0n, 0n, 77n, 77n], 1]);
});

test("after a wrong salt more salts are asked for a minute after the last question", async () => {
    const server = withoutSalts();
    const { session } = await openSession({}, { server });
    const asked = session.send(question());
    await pass(10);
    server.tell(wrongSalt(server.requests[0].msgId, 9));
    await pass(10);
    expect([await outcome(asked), saltsOf(server, "help.GetNearestDc"), server.seen("GetFutureSalts").length]).toEqual(["NearestDc", [9n], 1]);
    await pass(55_000);
    expect(server.seen("GetFutureSalts")).toHaveLength(1);
    await pass(25_000);
    expect(server.seen("GetFutureSalts")).toHaveLength(2);
});

test("a server that talks about other things is asked for its salts again after a minute, and gets nothing else", async () => {
    const server = withoutSalts();
    await openSession({}, { server });
    await pass(10);
    server.push(new Api.UpdatesTooLong().getBytes());
    await pass(58_000);
    expect(server.names()).toEqual(["GetFutureSalts"]);
    await pass(4000);
    expect([server.seen("GetFutureSalts").length, server.dialed.length]).toEqual([2, 1]);
    expect(server.names()).not.toContain("PingDelayDisconnect");
});

test.each([
    ["at once", 16, 1],
    ["over the next connection", 17, 2],
])("a question for salts that is refused for its time is asked again %s", async (_when, errorCode, connections) => {
    const server = withoutSalts();
    await openSession({}, { server });
    await pass(10);
    server.offeredSalts = new FakeServer().offeredSalts;
    server.tell(new Api.BadMsgNotification({ badMsgId: server.requests[0].msgId, badMsgSeqno: 0, errorCode }));
    await pass(1100);
    expect([server.dialed.length, server.seen("GetFutureSalts").length, server.names().includes("PingDelayDisconnect")]).toEqual([connections, 2, true]);
});

test("while a salt is known a refused question for more is not repeated", async () => {
    const [salt] = knownSalts();
    const { server, session } = await openSession({}, { server: withoutSalts(), salts: [salt] });
    await pass(10);
    expect(server.packets).toEqual([["GetFutureSalts", "PingDelayDisconnect"]]);
    server.isSilent = true;
    server.tell(new Api.BadMsgNotification({ badMsgId: server.requests[0].container!, badMsgSeqno: 0, errorCode: 16 }));
    void session.send(question()).catch(() => {});
    await pass(10);
    expect(server.packets.slice(1).flat().sort()).toEqual(["PingDelayDisconnect", "help.GetNearestDc"]);
});

test("salts are taken from an answer that comes over the next connection", async () => {
    const server = withoutSalts();
    const { session } = await openSession({}, { server });
    void session.send(question());
    await pass(10);
    server.drop();
    await pass(1100);
    server.tell(new Api.FutureSalts({ reqMsgId: server.requests[0].msgId, now: NOW, salts: [futureSalt(5, NOW - 1, NOW + 5000)] }));
    await pass(10);
    expect(saltsOf(server, "help.GetNearestDc")).toEqual([5n]);
});

test("the salt in the news of a new session is not taken over", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    await pass(10);
    server.push(new Api.NewSessionCreated({ firstMsgId: bigInt(1), uniqueId: bigInt(1), serverSalt: bigInt(77) }).getBytes());
    void session.send(question());
    await pass(10);
    expect(saltsOf(server, "help.GetNearestDc")).toEqual([0n]);
});

test("a session that stays open for hours changes to the salts of later hours and asks for more in time", async () => {
    const { server, session } = await openSession();
    for (let hour = 0; hour < 5; hour++) {
        void session.send(question());
        await pass(3_600_000);
    }
    expect(server.dialed).toHaveLength(1);
    expect([server.salts.includes(1n), server.salts.includes(2n), server.seen("GetFutureSalts").length >= 2]).toEqual([true, true, true]);
});

test("the next session of a data center starts with the salts of the last one", async () => {
    const server = new FakeServer();
    const first = await openSession({}, { server });
    await pass(10);
    await first.session.disconnect();
    server.forgetWhatWasSeen();
    const { session } = await openSession({}, { server, ...first.dc });
    void session.send(question());
    await pass(10);
    expect([server.packets, server.salts]).toEqual([[["help.GetNearestDc", "PingDelayDisconnect"]], [0n]]);
});
