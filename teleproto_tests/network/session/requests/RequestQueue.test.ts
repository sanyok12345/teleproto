import { expect, test } from "vitest";
import { RequestQueue } from "../../../../teleproto/network/session/requests/RequestQueue";
import type { RequestState } from "../../../../teleproto/network/session/requests/RequestState";

const state = (name: string) => ({ name }) as unknown as RequestState;
const namesOf = (states: Iterable<RequestState>) => [...states].map((one) => (one as unknown as { name: string }).name).join("");

test("requests that are sent again come before the new ones, each in their order", () => {
    const queue = new RequestQueue();
    const [a, b, c, d] = ["a", "b", "c", "d"].map(state);
    for (const one of [c, d]) queue.add(one);
    for (const one of [a, b]) queue.addAgain(one);
    expect([namesOf(queue.next()), namesOf([queue.first!]), queue.size, queue.hasNext]).toEqual(["abcd", "a", 4, true]);
    expect([queue.remove(b), queue.remove(b), queue.has(b), namesOf(queue.next())]).toEqual([true, false, false, "acd"]);
});

test("held requests do not leave, and come back before the new ones", () => {
    const queue = new RequestQueue();
    const [a, b, c] = ["a", "b", "c"].map(state);
    for (const one of [a, b, c]) queue.add(one);
    queue.hold(b);
    expect([namesOf(queue.next()), queue.size, queue.has(b)]).toEqual(["ac", 3, true]);
    queue.release();
    expect(namesOf(queue.next())).toBe("bac");
    queue.hold(b);
    expect([namesOf(queue.takeAll()), queue.size, queue.hasNext]).toEqual(["bac", 0, false]);
});

test("a queue may change while requests are taken from it", () => {
    const queue = new RequestQueue();
    const states = ["a", "b", "c", "d"].map(state);
    for (const one of states) queue.add(one);
    const taken: RequestState[] = [];
    for (const one of queue.next()) {
        queue.remove(one);
        taken.push(one);
        if (one === states[1]) queue.hold(states[2]);
    }
    expect([namesOf(taken), queue.size]).toEqual(["abd", 1]);
});
