import { expect, test } from "vitest";
import { Api } from "../../../teleproto";
import { RequestState } from "../../../teleproto/network/session/requests/RequestState";
import { rpcResult, yes, type FakeServer } from "../fakeServer";
import { knownSalts, message, openSession, outcome, pass, refusal, stopTheClock } from "../openSession";

stopTheClock();

const sent = (server: FakeServer) => server.seen("messages.SendMessage");
const texts = (server: FakeServer) => sent(server).map(({ request }) => request.message).join("");

async function opened() {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    server.answer = () => undefined;
    await pass(10);
    /** Sends messages, each of which follows the one before it. */
    const sendInOrder = (names: string, first?: RequestState) => {
        const states = [...names].map((text) => new RequestState(message(text)));
        states.forEach((state, index) => {
            const earlier = index ? states[index - 1] : first;
            state.follows = earlier ? [earlier] : [];
            session.addStateToQueue(state);
        });
        return states;
    };
    return { server, session, sendInOrder };
}

test("each message names the one it follows, in one packet or in several", async () => {
    const { server, sendInOrder } = await opened();
    const [, second] = sendInOrder("12");
    await pass(10);
    sendInOrder("3", second);
    await pass(10);
    const [one, two, three] = sent(server);
    expect([texts(server), one.after, two.after, three.after]).toEqual(["123", undefined, `${one.msgId}`, `${two.msgId}`]);
});

test("messages stay in order across a lost connection, others do not wait for them", async () => {
    const { server, session, sendInOrder } = await opened();
    const [first] = sendInOrder("1");
    await pass(10);
    server.isSilent = true;
    server.drop();
    sendInOrder("23", first);
    session.send(message("x")).catch(() => {});
    await pass(1100);
    expect(texts(server)).toBe("1x");
    server.isSilent = false;
    server.tell(new Api.MsgsStateInfo({ reqMsgId: server.seen("MsgsStateReq")[0].msgId, info: Buffer.from([1]) }));
    await pass(10);
    expect(texts(server)).toBe("1x123");
    const [one, two, three] = sent(server).slice(2);
    expect([one.after, two.after, three.after]).toEqual([undefined, `${one.msgId}`, `${two.msgId}`]);
});

test("messages wait for one that pauses", async () => {
    const { server, sendInOrder } = await opened();
    const [first] = sendInOrder("1");
    await pass(10);
    server.push(rpcResult(sent(server)[0].msgId, refusal(400, "CONNECTION_NOT_INITED").getBytes()));
    await pass(10);
    sendInOrder("2", first);
    await pass(500);
    expect(texts(server)).toBe("1");
    await pass(600);
    expect(texts(server)).toBe("112");
});

test("a message after one that was answered or cancelled goes without a link", async () => {
    const { server, session, sendInOrder } = await opened();
    server.answer = () => yes;
    const [answered] = sendInOrder("1");
    await pass(10);
    server.answer = () => undefined;
    const [cancelled] = sendInOrder("2");
    session.cancelRequest(cancelled, new Error("enough"));
    sendInOrder("3", answered);
    sendInOrder("4", cancelled);
    await pass(10);
    expect([texts(server), sent(server).map(({ after }) => after)]).toEqual(["134", [undefined, undefined, undefined]]);
});

test("a message after one that has failed is given back instead of overtaking it", async () => {
    const { server, sendInOrder } = await opened();
    server.answer = () => refusal(420, "FLOOD_WAIT_5");
    const [refused] = sendInOrder("1");
    await pass(10);
    const [second, third] = sendInOrder("23", refused);
    await pass(10);
    expect([await outcome(second.promise), await outcome(third.promise), texts(server)]).toEqual([
        "EarlierRequestGoneError: A request that messages.SendMessage has to follow is not on its way",
        "EarlierRequestGoneError: A request that messages.SendMessage has to follow is not on its way",
        "1",
    ]);
});
