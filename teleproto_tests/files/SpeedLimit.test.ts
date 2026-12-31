import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SpeedLimit } from "../../teleproto/client/files/balance/SpeedLimit";
import { ORDINARY, PREMIUM_UPLOAD } from "../../teleproto/client/files/balance/SpeedLimits";

const MB = 1024 * 1024;
const PART = MB / 2;
const ordinary = () => new SpeedLimit(ORDINARY, 10);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function departures(sizes: number[], limit = ordinary()): number[] {
    return sizes.map((size) => limit.book(size).at);
}

const parts = (count: number, size = PART) => Array.from({ length: count }, () => size);

test("32 MB leave at once, 100 MB within five seconds", () => {
    const at = departures(parts(401)).map(Math.round);
    const start = at[0];
    const leavingAt = (ms: number) => at.filter((moment) => moment - start === ms).length;
    expect([0, 1010, 2020, 3030, 5010, 6020, 7030, 8040, 10_020].map(leavingAt)).toEqual([64, 64, 64, 8, 64, 64, 64, 8, 1]);
});

test("no span of time ever holds more than Telegram allows", () => {
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    const sizes = Array.from({ length: 3000 }, () => 1 + random(MB));
    const at = departures(sizes);
    for (const [ms, most] of [[1000, 32 * MB], [5000, 100 * MB]]) {
        let from = 0;
        let sum = 0;
        for (let i = 0; i < at.length; i++) {
            for (sum += sizes[i]; at[from] <= at[i] - ms; from++) sum -= sizes[from];
            expect(sum).toBeLessThanOrEqual(most);
        }
    }
    expect(at).toEqual([...at].sort((a, b) => a - b));
});

test("after a pause everything may leave at once again", async () => {
    const limit = ordinary();
    departures(parts(200), limit);
    await vi.advanceTimersByTimeAsync(8040);
    expect(departures(parts(65), limit).map((at) => Math.round(at - performance.now()))).toEqual([...parts(64, 0), 1010]);
});

test("a part that is answered late counts from its answer and holds up no other", async () => {
    const limit = ordinary();
    const [first] = parts(64).map((size) => limit.book(size));
    await vi.advanceTimersByTimeAsync(300);
    limit.correct(first, PART, performance.now());
    expect(departures(parts(64), limit).map((at) => Math.round(at - performance.now()))).toEqual([...parts(63, 710), 1010]);
});

test("a part that is answered after others have taken its place counts anew", async () => {
    const limit = ordinary();
    const late = parts(64).map((size) => limit.book(size)).slice(8);
    departures(parts(64), limit);
    await vi.advanceTimersByTimeAsync(1510);
    for (const part of late) limit.correct(part, PART, performance.now());
    expect(departures(parts(64), limit).map((at) => Math.round(at - performance.now()))).toEqual([...parts(8, 510), ...parts(56, 1010)]);
});

test("a part counts with the bytes that have really come", async () => {
    const limit = ordinary();
    const [first, second, third] = parts(64).map((size) => limit.book(size));
    limit.correct(first, PART / 4);
    limit.correct(second, PART / 4);
    const now = performance.now();
    expect([PART, PART / 2, 1].map((bytes) => Math.round(limit.book(bytes).at - now))).toEqual([0, 0, 1010]);
    await vi.advanceTimersByTimeAsync(20_000);
    limit.book(1);
    limit.correct(third, 0);
    expect(departures(parts(65), limit).map((at) => Math.round(at - performance.now()))).toEqual([...parts(63, 0), 1010, 1010]);
});

test("a Premium account uploads 40 MB in a second", () => {
    const at = departures(parts(161), new SpeedLimit(PREMIUM_UPLOAD, 10)).map(Math.round);
    expect([at[79] - at[0], at[80] - at[0], at[160] - at[0]]).toEqual([0, 1010, 2020]);
});
