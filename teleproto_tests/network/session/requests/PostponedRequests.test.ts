import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PostponedRequests } from "../../../../teleproto/network/session/requests/PostponedRequests";
import type { RequestState } from "../../../../teleproto/network/session/requests/RequestState";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const state = () => ({ pausedS: 0 }) as RequestState;

function postponed() {
    const startedAt = performance.now();
    const returned: [number, number][] = [];
    const requests = new PostponedRequests((states) => void returned.push([Math.round((performance.now() - startedAt) / 1000), states.length]));
    return { requests, returned };
}

async function pausesOf(longestS?: number) {
    const { requests, returned } = postponed();
    const one = state();
    const pauses: number[] = [];
    for (let i = 0; i < 9 && requests.add(one, longestS); i++) {
        const before = performance.now();
        while (returned.length === i) await vi.advanceTimersByTimeAsync(100);
        pauses.push(Math.round((performance.now() - before) / 1000));
    }
    return pauses;
}

test("the pauses of a request grow from one to 64 seconds and may be limited in all", async () => {
    expect([await pausesOf(), await pausesOf(60), await pausesOf(8)]).toEqual([[1, 2, 4, 8, 16, 32, 64, 64, 64], [1, 2, 4, 8, 16], [1, 2, 4]]);
});

test("requests come back at their own times, with one timer for all", async () => {
    const { requests, returned } = postponed();
    const [first, second, third] = [state(), Object.assign(state(), { pausedS: 1 }), state()];
    for (const one of [second, first, third]) requests.add(one);
    expect([requests.size, requests.has(first), vi.getTimerCount()]).toEqual([3, true, 1]);
    requests.remove(third);
    await vi.advanceTimersByTimeAsync(3000);
    expect([returned, requests.size, vi.getTimerCount()]).toEqual([[[1, 1], [2, 1]], 0, 0]);
});

test("nothing comes back after all were taken", async () => {
    const { requests, returned } = postponed();
    const states = [state(), state()];
    for (const one of states) requests.add(one);
    expect([requests.takeAll().length, requests.size, vi.getTimerCount()]).toEqual([2, 0, 0]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(returned).toEqual([]);
});

test("any number of requests may pause", async () => {
    const { requests, returned } = postponed();
    for (let i = 0; i < 200_000; i++) requests.add(Object.assign(state(), { pausedS: i % 2 }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(returned).toEqual([[1, 100_000], [2, 100_000]]);
});
