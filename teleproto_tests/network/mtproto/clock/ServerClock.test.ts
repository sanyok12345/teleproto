import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";

const START = 1_700_000_000;

beforeEach(() => void vi.useFakeTimers({ now: START * 1000 }));
afterEach(() => void vi.useRealTimers());

const now = () => performance.now();

function clock() {
    const time = new ServerClock();
    return { time, lead: () => Math.round((time.at(now()) - START) * 1000) / 1000 };
}

const idAt = (seconds: number) => BigInt(START + seconds) << 32n;

test("the first message sets the time, later ones only move it forward", () => {
    const { time, lead } = clock();
    const leads = [-20, -30, -10, -10.00001, 5].map((seconds) => {
        time.observe(START + seconds, now());
        return lead();
    });
    expect(leads).toEqual([-20, -20, -10, -10, 5]);
});

test("a time that proved wrong is given up, and the next message sets it", () => {
    const { time, lead } = clock();
    expect(time.isReliable).toBe(false);
    time.observe(START + 100, now());
    expect(time.isReliable).toBe(true);
    time.correct(START - 5, now());
    expect([lead(), time.isReliable]).toEqual([-5, false]);
    time.observe(START - 6, now());
    expect([lead(), time.isReliable]).toEqual([-6, true]);
});

test("the time runs on whatever happens to the clock of the system", async () => {
    const { time, lead } = clock();
    time.observe(START, now());
    for (const seconds of [3600, -3600]) {
        vi.setSystemTime((START + seconds) * 1000);
        await vi.advanceTimersByTimeAsync(2500);
    }
    expect(lead()).toBe(5);
});

test("an answer more than 15 seconds older than its question sets the time back", () => {
    const { time, lead } = clock();
    time.observe(START, now());
    time.compare(idAt(-15), idAt(0), now());
    expect(lead()).toBe(0);
    time.compare(idAt(-16), idAt(0), now());
    expect([lead(), time.isReliable]).toEqual([-16, false]);
});
