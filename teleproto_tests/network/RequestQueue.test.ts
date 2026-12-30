import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { RequestState } from "../../teleproto/network/mtproto/RequestState";
import { RequestQueue } from "../../teleproto/network/session/RequestQueue";

const user = (id: number) => new Api.InputPeerUser({ userId: bigInt(id), accessHash: bigInt(1) });
const send = (id: number) => new RequestState(new Api.messages.SendMessage({ peer: user(id), message: "hi" }));

function queued(...states: RequestState[]) {
    const queue = new RequestQueue();
    for (const state of states) queue.push(state);
    return queue;
}

function sent(queue: RequestQueue, count: number) {
    const states = queue.requests.splice(0, count);
    for (const state of states) state.msgId = bigInt(1);
    return states;
}

test("every message waits for the one queued before it", () => {
    const forward = new RequestState(new Api.messages.ForwardMessages({ fromPeer: user(2), toPeer: user(1), id: [5] }));
    const other = new RequestState(new Api.help.GetConfig());
    const states = [send(1), send(2), other, send(1), forward];
    queued(...states);
    expect(states.map(({ after }) => after && states.indexOf(after))).toEqual([undefined, 0, undefined, 1, 3]);
});

test("a message waits for the one that returned to the queue, not for the one on its way", () => {
    const [first, second, third] = [send(1), send(1), send(1)];
    const queue = queued(first);
    sent(queue, 1);
    queue.push(second);
    expect(second.after).toBeUndefined();
    queue.requeue(sent(queue, 1));
    queue.push(third);
    expect(third.after).toBe(second);
});

test("a repeated message keeps its place before the later ones", () => {
    const [first, second] = [send(1), send(1)];
    const queue = queued(first, second);
    sent(queue, 1);
    queue.push(first);
    expect([first.after, second.after]).toEqual([undefined, first]);
});

test("a cancelled message leaves the order of the others", async () => {
    const [first, cancelled, last] = [send(1), send(1), send(1)];
    const queue = queued(first, cancelled);
    queue.remove(cancelled);
    cancelled.finished.resolve();
    await cancelled.finished.promise;
    queue.push(last);
    expect(last.after).toBe(first);
});

test("messages that are done are not kept by the later ones", async () => {
    const states = [send(1), send(2), send(3)];
    const queue = queued(...states);
    sent(queue, 3);
    states[0].finished.resolve();
    states[1].finished.resolve();
    await states[1].finished.promise;
    expect(states.map(({ after }) => after && states.indexOf(after))).toEqual([undefined, undefined, 1]);
    expect(states[2].afterMsgId).toBeUndefined();
});

test("a message still follows the last one after that got its header", () => {
    const [first, second] = [send(1), send(1)];
    const queue = queued(first);
    first.request = new Api.InvokeWithLayer({ layer: 1, query: first.request as Api.AnyRequest });
    queue.push(second);
    expect(second.after).toBe(first);
});

test("any number of requests returns to the queue in order", () => {
    const states = Array.from({ length: 130_000 }, () => new RequestState(new Api.help.GetConfig()));
    const [later, ...early] = states.reverse();
    const queue = queued(later);
    queue.requeue(early);
    expect(queue.requests).toHaveLength(states.length);
    expect([queue.requests[0] === early[0], queue.requests.at(-1) === later]).toEqual([true, true]);
});
