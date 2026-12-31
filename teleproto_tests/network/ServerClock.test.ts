import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ServerClock } from "../../teleproto/network/mtproto/ServerClock";

const NOW = 1_800_000_000;
const HOUR = 3600;

beforeEach(() => void vi.useFakeTimers({ now: NOW * 1000 }));
afterEach(() => void vi.useRealTimers());

test("the first message of the server sets the clock, later ones only move it forward", () => {
    const clock = new ServerClock();
    expect([clock.now(), clock.snapshot()]).toEqual([NOW, undefined]);
    clock.observe(NOW - HOUR);
    clock.observe(NOW - HOUR - 5);
    expect(clock.now()).toBe(NOW - HOUR);
    clock.observe(NOW - HOUR + 5);
    expect(clock.snapshot()).toEqual({ server: NOW - HOUR + 5, local: NOW });
    clock.offset = 0;
    expect(clock.now()).toBe(NOW);
});

test.each([
    ["the clock is right", 0, 0, 0],
    ["the clock is always an hour slow", HOUR, 0, 0],
    ["the clock is always an hour fast", -HOUR, 0, 0],
    ["the clock was set back meanwhile", 0, -HOUR, -600],
    ["the clock was set forward meanwhile", 0, HOUR, HOUR],
])("a reading of ten minutes ago: %s", (_, offset, moved, error) => {
    const clock = new ServerClock();
    vi.setSystemTime((NOW + 600 + moved) * 1000);
    clock.restore({ server: NOW + offset, local: NOW });
    expect(clock.now()).toBe(NOW + offset + 600 + error);
    expect(clock.snapshot()).toBeUndefined();
    clock.observe(NOW + offset + 600);
    expect(clock.now()).toBe(NOW + offset + 600);
});

test.each([HOUR, -HOUR])("a client that runs does not notice that the clock of the computer is set by %d seconds", (jump) => {
    const onNews = vi.fn();
    const clock = new ServerClock(onNews);
    clock.observe(NOW - 2);
    vi.setSystemTime((NOW + jump) * 1000);
    vi.advanceTimersByTime(10_000);
    expect([clock.now(), clock.offset]).toEqual([NOW + 8, -2 - jump]);
    expect(onNews).not.toHaveBeenCalled();
    clock.observe(NOW + 8);
    expect(onNews).toHaveBeenCalledTimes(1);
    expect(clock.snapshot()).toEqual({ server: NOW + 8, local: NOW + jump + 10 });
});

test("readings that cannot be right are ignored", () => {
    const impossible = [{ server: 5, local: 5 }, { server: 1e300, local: 0 }, { server: NOW, local: NOW - 400 * 24 * HOUR }, { server: 2 ** 31 + 1, local: NOW }];
    for (const reading of impossible) {
        const clock = new ServerClock();
        clock.restore(reading);
        expect(clock.now()).toBe(NOW);
    }
});

test("a clock the server has set is not replaced by a remembered one", () => {
    const clock = new ServerClock();
    clock.observe(NOW + 7);
    clock.restore({ server: NOW + HOUR, local: NOW });
    expect(clock.now()).toBe(NOW + 7);
});

test("a difference of five seconds to the saved reading is news", () => {
    const onNews = vi.fn();
    const clock = new ServerClock(onNews);
    clock.restore({ server: NOW + HOUR, local: NOW });
    clock.observe(NOW + HOUR + 4);
    expect(onNews).not.toHaveBeenCalled();
    clock.observe(NOW + HOUR + 5);
    expect(onNews).toHaveBeenCalledTimes(1);
    clock.snapshot();
    clock.observe(NOW + HOUR + 9);
    expect(onNews).toHaveBeenCalledTimes(1);
});
