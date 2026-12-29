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

test("messages wait only for the earlier ones of the same chat", () => {
    const forward = new RequestState(new Api.messages.ForwardMessages({ fromPeer: user(2), toPeer: user(1), id: [5] }));
    const other = new RequestState(new Api.help.GetConfig());
    const states = [send(1), send(2), other, send(1), forward, send(2)];
    queued(...states);
    expect(states.map(({ after }) => after && states.indexOf(after))).toEqual([undefined, undefined, undefined, 0, 3, 1]);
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

test("the queue forgets messages that are done", async () => {
    const states = [send(1), send(1), send(2)];
    const queue = queued(...states);
    sent(queue, 3);
    for (const state of states) state.finished.resolve();
    await states[2].finished.promise;
    expect((queue as unknown as { lastMessages: Map<string, RequestState> }).lastMessages.size).toBe(0);
});
