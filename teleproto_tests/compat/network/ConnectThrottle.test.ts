import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConnectThrottle } from "../../../teleproto/network";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

const wait = (throttle: ConnectThrottle) => Math.max(0, throttle.nextAttemptAt() - Date.now());

/** The seconds at which attempts are made when each of them is made as soon as it may be. */
function attempts(throttle: ConnectThrottle, count: number, after = () => {}) {
    return Array.from({ length: count }, () => {
        vi.advanceTimersByTime(wait(throttle));
        throttle.attempt();
        after();
        return Date.now() / 1000;
    });
}

test("the time of the next attempt is told by the clock of the system, and is 0 if it may be made now", () => {
    const throttle = new ConnectThrottle();
    vi.advanceTimersByTime(5000);
    expect(throttle.nextAttemptAt()).toBe(0);
    throttle.attempt();
    expect(throttle.nextAttemptAt()).toBe(6000);
});

test("pauses grow while nothing connects, and end with a connection", () => {
    const throttle = new ConnectThrottle();
    expect(attempts(throttle, 6)).toEqual([0, 1, 4, 8, 16, 32]);
    throttle.connected();
    expect(wait(throttle)).toBeLessThanOrEqual(8000);
});

test("a session that is needed may try more often", () => {
    const throttle = new ConnectThrottle();
    throttle.setOnline(true);
    expect(attempts(throttle, 6)).toEqual([0, 0, 0, 0, 1, 5]);
});

test("a server that has too many connections is left alone", () => {
    const throttle = new ConnectThrottle();
    throttle.setOnline(true);
    expect(attempts(throttle, 4, () => throttle.transportFlooded())).toEqual([0, 1, 4, 8]);
});

test("a change of the network ends all pauses", () => {
    const throttle = new ConnectThrottle();
    attempts(throttle, 6, () => throttle.transportFlooded());
    expect(wait(throttle)).toBeGreaterThan(0);
    throttle.networkChanged();
    expect(wait(throttle)).toBe(0);
});

test("attempts from before can be told with their time", () => {
    vi.advanceTimersByTime(100_000);
    const throttle = new ConnectThrottle();
    throttle.attempt(Date.now() - 400);
    expect(wait(throttle)).toBe(600);
    throttle.transportFlooded(Date.now() - 100);
    expect(wait(throttle)).toBe(900);
});
