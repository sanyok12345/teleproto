import { expect, test } from "vitest";
import { Api } from "../../../../teleproto";
import { RequestState } from "../../../../teleproto/network/session/requests/RequestState";

const message = (text: string) => new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: text });

test("a request is open until it is answered or fails, and can be opened again only after that", async () => {
    const state = new RequestState<number>(message("hi"));
    const first = state.promise;
    state.resetPromise();
    expect([state.promise === first, state.isSettled, state.isDone]).toEqual([true, false, false]);
    state.reject(new Error("refused"));
    await expect(first).rejects.toThrow("refused");
    expect([state.isSettled, state.isDone]).toEqual([true, false]);
    state.resetPromise();
    expect([state.promise === first, state.isSettled]).toEqual([false, false]);
    state.resolve(7);
    state.reject(new Error("too late"));
    expect([await state.promise, state.isSettled, state.isDone]).toEqual([7, true, true]);
});

test("a request that nobody looks at may fail without a word", async () => {
    const state = new RequestState(message("hi"));
    state.reject(new Error("refused"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(state.isSettled).toBe(true);
});

test("a request is compressed once, and again only if somebody has changed it", () => {
    const state = new RequestState(message("x".repeat(400)));
    const body = state.body(1n, 128);
    expect([body.length < 100, state.body(2n, 128) === body]).toEqual([true, true]);
    state.data = message("y".repeat(400)).getBytes();
    expect(state.body(3n, 128)).not.toEqual(body);
    const short = new RequestState(message("x".repeat(400)));
    expect(short.body(1n, 1024)).toBe(short.data);
});
