import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { RequestState } from "../../../teleproto/network/session/requests/RequestState";
import { rpcResult } from "../fakeServer";
import { answersQuestions, knownSalts, nearest, openSession, outcome, pass, question, refuse, stopTheClock } from "../openSession";

stopTheClock();

const enough = new Error("enough");

async function opened() {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    server.answer = () => undefined;
    await pass(10);
    server.forgetWhatWasSeen();
    const send = (count = 1) => Array.from({ length: count }, () => new RequestState(question())).map((state) => (session.addStateToQueue(state), state));
    const dropped = () => server.seen("RpcDropAnswer").map(({ request }) => `${request.reqMsgId}`);
    return { server, session, send, dropped };
}

test("a request that has not left is never sent", async () => {
    const { server, session, send } = await opened();
    const [cancelled, other] = send(2);
    session.cancelRequest(cancelled, enough);
    await pass(10);
    expect([server.packets, await outcome(cancelled.promise), await outcome(other.promise)]).toEqual([[["help.GetNearestDc"]], "Error: enough", "waits"]);
});

test("a request that was cancelled before it was handed over is not taken", async () => {
    const { server, session, send } = await opened();
    const [state] = send();
    session.cancelRequest(state, enough);
    session.addStateToQueue(state);
    await pass(10);
    expect(server.packets).toEqual([]);
});

test("the answer to a request on its way is given up, its neighbours are left alone", async () => {
    const { server, session, send, dropped } = await opened();
    const [first, second, third] = send(3);
    await pass(10);
    const ids = server.requests.map(({ msgId }) => msgId);
    for (const state of [first, third]) session.cancelRequest(state, enough);
    await pass(10);
    expect([server.packets.slice(1), dropped()]).toEqual([[["RpcDropAnswer", "RpcDropAnswer"]], [`${ids[0]}`, `${ids[2]}`]]);
    for (const msgId of ids) server.push(rpcResult(msgId, nearest().getBytes()));
    await pass(10);
    expect(await Promise.all([first, second, third].map(({ promise }) => outcome(promise)))).toEqual(["Error: enough", "NearestDc", "Error: enough"]);
});

test("a cancelled request does not come back with its container", async () => {
    const { server, session, send } = await opened();
    const [cancelled, other] = send(2);
    await pass(10);
    session.cancelRequest(cancelled, enough);
    server.answer = answersQuestions;
    server.tell(new Api.BadServerSalt({ badMsgId: server.requests[0].container!, badMsgSeqno: 0, errorCode: 48, newServerSalt: bigInt(7) }));
    await pass(10);
    expect([server.seen("help.GetNearestDc").length, await outcome(other.promise)]).toEqual([3, "NearestDc"]);
});

test("without a connection the server hears of it on the next one", async () => {
    const { server, session, send, dropped } = await opened();
    const [state] = send();
    await pass(10);
    const [{ msgId }] = server.requests;
    server.accept = refuse;
    server.drop();
    await pass(10);
    session.cancelRequest(state, enough);
    server.accept = () => {};
    server.forgetWhatWasSeen();
    await pass(5000);
    expect([server.packets[0], dropped()]).toEqual([["RpcDropAnswer", "PingDelayDisconnect"], [`${msgId}`]]);
});

test("a request cancelled in the moment its connection ends is named to the server on the next one", async () => {
    const { server, session, send, dropped } = await opened();
    const [state] = send();
    await pass(10);
    const [{ msgId }] = server.requests;
    session.reconnect();
    session.cancelRequest(state, enough);
    await pass(1100);
    expect(dropped()).toEqual([`${msgId}`]);
});

test("a session that was stopped does not name the requests of its past to the server", async () => {
    const { server, session, send, dropped } = await opened();
    const [state] = send();
    await pass(10);
    server.accept = refuse;
    server.drop();
    await pass(10);
    session.cancelRequest(state, enough);
    await session.disconnect();
    server.accept = () => {};
    void session.connect(server.connection());
    await pass(5000);
    expect([session.isConnected(), dropped()]).toEqual([true, []]);
});

test("a request can be cancelled while it pauses and after it was answered", async () => {
    const { server, session, send, dropped } = await opened();
    server.answer = () => new Api.RpcError({ errorCode: 400, errorMessage: "CONNECTION_NOT_INITED" });
    const [pausing] = send();
    await pass(10);
    session.cancelRequest(pausing, enough);
    server.answer = answersQuestions;
    const [answered] = send();
    await pass(10);
    session.cancelRequest(answered, enough);
    await pass(5000);
    expect([await outcome(pausing.promise), await outcome(answered.promise), dropped(), server.seen("help.GetNearestDc").length]).toEqual(["Error: enough", "NearestDc", [], 2]);
});

test("the answers to cancelled requests that come all the same do not cost the connection", async () => {
    const { server, session, send } = await opened();
    const [wanted, ...cancelled] = send(9);
    await pass(10);
    const { connection } = session;
    for (const state of cancelled) session.cancelRequest(state, enough);
    for (const { msgId } of server.requests.slice(1, 9)) server.push(rpcResult(msgId, Buffer.alloc(512 * 1024, 1)));
    server.push(rpcResult(server.requests[0].msgId, nearest().getBytes()));
    await pass(10);
    expect([await outcome(wanted.promise), session.connection === connection]).toEqual(["NearestDc", true]);
});
