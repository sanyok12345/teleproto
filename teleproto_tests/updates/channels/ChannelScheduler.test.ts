import { afterEach, beforeEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { ChannelScheduler } from "../../../teleproto/client/updates/channels/ChannelScheduler";

const INTERVAL_MS = 250;
const ANSWER_MS = 100;
const CONCURRENCY = 10;

beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
    vi.useRealTimers();
});

function harness() {
    const scheduler = new ChannelScheduler(INTERVAL_MS, CONCURRENCY);
    const startedAt = new Map<string, number>();
    const add = (name: string, urgent = false) =>
        void scheduler.schedule(name, async () => {
            startedAt.set(name, Date.now());
            await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
        }, urgent);
    scheduler.start();
    return { scheduler, add, startedAt, times: () => [...startedAt.values()] };
}

const names = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);

test("missed updates are asked for ten channels at a time without the interval of the polls", async () => {
    const { add, times } = harness();
    for (const name of names("missed", 30)) add(name, true);
    await vi.advanceTimersByTimeAsync(1000);
    assert.deepEqual(times(), [...Array(10).fill(0), ...Array(10).fill(ANSWER_MS), ...Array(10).fill(2 * ANSWER_MS)]);
});

test("polls keep their interval and let missed updates go first", async () => {
    const { add, startedAt } = harness();
    for (const name of names("poll", 3)) add(name);
    await vi.advanceTimersByTimeAsync(10);
    add("missed", true);
    await vi.advanceTimersByTimeAsync(2000);
    assert.deepEqual(Object.fromEntries(startedAt), { poll0: 0, missed: 10, poll1: 260, poll2: 510 });
});

test("one channel is asked one question at a time", async () => {
    const { add, times } = harness();
    add("7", true);
    add("7", true);
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(times()[0], ANSWER_MS);
});

test("after a flood wait missed updates keep the interval until all are there", async () => {
    const { scheduler, add, startedAt } = harness();
    for (const name of names("missed", 13)) add(name, true);
    await vi.advanceTimersByTimeAsync(1);
    for (let refused = 0; refused < 10; refused++) scheduler.pause(5000);
    assert.equal(scheduler.state.requestInterval, 2 * INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(10_000);
    const [first, second, third] = names("missed", 13).slice(10).map((name) => startedAt.get(name)!);
    assert.equal(first, 5001);
    assert.ok(second - first >= INTERVAL_MS && third - second >= INTERVAL_MS);
    for (const name of names("later", 3)) add(name, true);
    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(names("later", 3).map((name) => startedAt.get(name)), Array(3).fill(startedAt.get("later0")));
});
