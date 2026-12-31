import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { rpcResult, type FakeServer } from "../fakeServer";
import { answersQuestions, knownSalts, nearest, openSession, outcome, pass, question, stopTheClock } from "../openSession";

stopTheClock();

const badMessage = (badMsgId: bigInt.BigInteger, errorCode: number) => new Api.BadMsgNotification({ badMsgId, badMsgSeqno: 1, errorCode });
const questions = (server: FakeServer) => server.seen("help.GetNearestDc");
const sessions = (server: FakeServer) => new Set(server.requests.map(({ session }) => session)).size;

/** A session with requests on their way, in one packet. */
async function waiting(count = 1, ...[options, setting]: Parameters<typeof openSession>) {
    const opened = await openSession(options, { salts: knownSalts(), ...setting });
    const { server, session } = opened;
    server.answer = () => undefined;
    await pass(10);
    const asked = Array.from({ length: count }, () => session.send(question()));
    for (const request of asked) request.catch(() => {});
    await pass(10);
    return { ...opened, asked, outcomes: () => Promise.all(asked.map(outcome)) };
}

test("a new session of the server gets the requests from before its first message again, and the updates are fetched", async () => {
    const { server, told, outcomes } = await waiting();
    server.answer = answersQuestions;
    server.push(new Api.NewSessionCreated({ firstMsgId: questions(server)[0].msgId.plus(4), uniqueId: bigInt(1), serverSalt: bigInt(9) }).getBytes());
    await pass(10);
    expect([await outcomes(), questions(server).length, told.at(-1), server.dialed.length]).toEqual([["NearestDc"], 2, "UpdatesTooLong", 1]);
});

test("only the main session has the updates fetched", async () => {
    const { server, told } = await waiting(1, { isMainSender: false });
    server.push(new Api.NewSessionCreated({ firstMsgId: bigInt(1), uniqueId: bigInt(1), serverSalt: bigInt(9) }).getBytes());
    await pass(10);
    expect([questions(server).length, told]).toEqual([1, ["connecting", "connect", "state 1"]]);
});

test.each([
    [16, 1, 1, 0],
    [20, 1, 1, 0],
    [17, 2, 2, 0],
    [32, 2, 1, 1],
    [18, 2, 1, 1],
    [64, 2, 1, 1],
    [99, 2, 1, 1],
])("after code %i the request is answered over connection %i in session %i", async (code, connections, sessionCount, askedAbout) => {
    const { server, outcomes } = await waiting();
    server.answer = answersQuestions;
    server.tell(badMessage(questions(server)[0].msgId, code));
    await pass(1100);
    expect([await outcomes(), server.dialed.length, sessions(server), server.seen("MsgsStateReq").length]).toEqual([["NearestDc"], connections, sessionCount, askedAbout]);
});

/** Answers questions with this until it is tired of it. */
function refuseQuestions(server: FakeServer, errorCode: number, times: number) {
    let left = times;
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.help.GetNearestDc)) return undefined;
        if (left-- <= 0) return nearest();
        server.tell(badMessage(msgId, errorCode));
        return undefined;
    };
}

test("the second refusal of the order of numbers starts a new session, and so on", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    refuseQuestions(server, 32, 3);
    const asked = session.send(question());
    await pass(20_000);
    expect([await outcome(asked), sessions(server), server.dialed.length]).toEqual(["NearestDc", 2, 4]);
});

test("a message that is refused for ever ends after five attempts", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    refuseQuestions(server, 64, Infinity);
    const asked = session.send(question());
    await pass(60_000);
    expect([await outcome(asked), questions(server).length]).toEqual([expect.stringMatching(/^BadMessageError/), 5]);
});

test("a message that was called invalid but is known to the server is not sent again", async () => {
    const { server, outcomes } = await waiting();
    const [{ msgId }] = questions(server);
    server.answer = (request, questionId) => {
        if (!(request instanceof Api.MsgsStateReq)) return undefined;
        server.tell(new Api.MsgsStateInfo({ reqMsgId: questionId, info: Buffer.from([4]) }));
        server.push(rpcResult(msgId, nearest().getBytes()));
        return new Promise(() => {});
    };
    server.tell(badMessage(msgId, 64));
    await pass(1100);
    expect([await outcomes(), questions(server).length, server.dialed.length]).toEqual([["NearestDc"], 1, 2]);
});

test("a container that is refused counts for each of its messages", async () => {
    const { server, outcomes } = await waiting(3);
    server.answer = answersQuestions;
    server.tell(badMessage(questions(server)[0].container!, 16));
    await pass(10);
    expect([await outcomes(), questions(server).length]).toEqual([["NearestDc", "NearestDc", "NearestDc"], 6]);
});

test("an answer that the server has announced is asked for", async () => {
    const { server, outcomes } = await waiting();
    const [{ msgId }] = questions(server);
    server.answer = (request) => {
        if (request instanceof Api.MsgResendReq) server.push(rpcResult(msgId, nearest().getBytes()), request.msgIds[0]);
        return undefined;
    };
    const answerMsgId = server.nextId();
    server.tell(new Api.MsgDetailedInfo({ msgId, answerMsgId, bytes: 100, status: 4 }));
    await pass(10);
    expect([server.packets.at(-1), await outcomes()]).toEqual([["MsgResendReq"], ["NearestDc"]]);
});

test("states that the server sends by itself count like the ones it was asked for", async () => {
    const { server, outcomes } = await waiting(2);
    const ids = questions(server).map(({ msgId }) => msgId);
    server.answer = answersQuestions;
    server.tell(new Api.MsgsAllInfo({ msgIds: ids, info: Buffer.from([4, 2]) }));
    await pass(10);
    expect([await outcomes(), questions(server).length]).toEqual([["waits", "NearestDc"], 3]);
});

test("a question about lost requests is asked again after a wrong salt", async () => {
    const { server, outcomes } = await waiting();
    let count = 0;
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.MsgsStateReq) || count++) return answersQuestions(request);
        server.tell(new Api.BadServerSalt({ badMsgId: msgId, badMsgSeqno: 0, errorCode: 48, newServerSalt: bigInt(7) }));
        return new Promise(() => {});
    };
    server.drop();
    await pass(1100);
    expect([await outcomes(), count, server.dialed.length]).toEqual([["NearestDc"], 2, 2]);
});

test("an answer that does not fit the question about states costs the connection", async () => {
    const { server, outcomes } = await waiting();
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.MsgsStateReq)) return undefined;
        server.answer = answersQuestions;
        server.tell(new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.from([4, 4]) }));
        return new Promise(() => {});
    };
    server.drop();
    await pass(5000);
    expect([server.dialed.length, await outcomes()]).toEqual([3, ["NearestDc"]]);
});

test("a key that the server has destroyed answers the request for it", async () => {
    const { session } = await openSession({ purpose: "logout", isMainSender: false }, { salts: knownSalts() });
    const destroyed = session.send(new Api.DestroyAuthKey());
    await pass(10);
    expect(await outcome(destroyed)).toBe("DestroyAuthKeyOk");
});
