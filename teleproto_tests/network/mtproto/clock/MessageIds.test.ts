import { expect, test } from "vitest";
import { MessageIds, secondOf, timeOf } from "../../../../teleproto/network/mtproto/clock/MessageIds";
import type { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";

function numbers(time = 1_700_000_000.75) {
    const clock = { time, at: () => clock.time };
    const ids = new MessageIds(clock as unknown as ServerClock);
    return { clock, ids, next: () => ids.next(0) };
}

test("an ID names the time of the server, its low bits are random", () => {
    const made = Array.from({ length: 50 }, () => numbers().next());
    const exact = (1_700_000_000n << 32n) + 0xc0000000n;
    expect(made.every((id) => id >> 22n === exact >> 22n && id % 4n === 0n)).toBe(true);
    expect(new Set(made).size).toBeGreaterThan(40);
    expect([secondOf(made[0]), Math.abs(timeOf(made[0]) - 1_700_000_000.75) < 0.001]).toEqual([1_700_000_000, true]);
});

test("IDs grow by random steps while the clock stands still or goes back", () => {
    const { clock, next } = numbers();
    let last = next();
    clock.time -= 1000;
    const steps = Array.from({ length: 200 }, () => Number(-last + (last = next())));
    expect(steps.every((step) => step % 8 === 0 && step >= 8 && step <= 8192)).toBe(true);
    expect(new Set(steps).size).toBeGreaterThan(100);
});

test("only content raises the sequence number, and a new session begins with one", () => {
    const { ids } = numbers();
    expect([false, true, false, false, true].map((isContent) => ids.sequence(isContent))).toEqual([0, 1, 2, 2, 3]);
    ids.reset();
    expect(ids.sequence(true)).toBe(1);
});

test("after a correction of the clock and in a new session the next ID may be lower", () => {
    const { clock, ids, next } = numbers();
    next();
    clock.time -= 1000;
    ids.sequence(true);
    ids.followClock();
    expect([secondOf(next()), ids.sequence(true)]).toEqual([1_699_999_000, 3]);
    clock.time -= 1000;
    ids.reset();
    expect([secondOf(next()), ids.sequence(true)]).toEqual([1_699_998_000, 1]);
});
