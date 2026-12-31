import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { after, at, immediate, onWakeUp } from "../../teleproto/platform/timers";

const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

test("a timer rings at its time and not before, however far away it is", async () => {
    const ring = vi.fn();
    const time = performance.now() + LONGEST_TIMEOUT_MS + 5000;
    at(time, ring);
    await vi.advanceTimersByTimeAsync(LONGEST_TIMEOUT_MS + 4000);
    expect(ring).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1010);
    expect([ring.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0]);
});

test("a timer can be cancelled at every stage", async () => {
    const ring = vi.fn();
    const cancel = [at(performance.now() - 1, ring), at(performance.now() + 5, ring), after(5, ring), immediate(ring)];
    for (const stop of cancel) stop();
    const late = at(performance.now() + 5, ring);
    vi.advanceTimersByTime(5);
    late();
    await vi.advanceTimersByTimeAsync(100);
    expect([ring.mock.calls.length, vi.getTimerCount()]).toEqual([0, 0]);
});

test("a page in the background, whose timers ring once a second, is not slowed down", async () => {
    vi.useRealTimers();
    const wait = globalThis.setTimeout;
    vi.stubGlobal("document", { hidden: true });
    vi.stubGlobal("setImmediate", undefined);
    vi.stubGlobal("setTimeout", (callback: () => void, ms = 0) => wait(callback, Math.max(1000, ms)));
    const startedAt = performance.now();
    for (const start of [(ring: () => void) => at(performance.now(), ring), (ring: () => void) => at(performance.now() + 1, ring), (ring: () => void) => after(2, ring)]) {
        await new Promise<void>((resolve) => void start(resolve));
    }
    const took = performance.now() - startedAt;
    expect([took >= 3, took < 500]).toEqual([true, true]);
});

test("whoever wants to know hears within ten seconds that the computer has slept", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const stop = [onWakeUp(first), onWakeUp(second)];
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 6000);
    await vi.advanceTimersByTimeAsync(10_000);
    stop[0]();
    vi.setSystemTime(Date.now() + 6000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 2]);
    stop[1]();
    expect(vi.getTimerCount()).toBe(0);
});
