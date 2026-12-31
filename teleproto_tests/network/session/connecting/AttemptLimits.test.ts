import { expect, test } from "vitest";
import { AttemptLimits } from "../../../../teleproto/network/session/connecting/AttemptLimits";

function limits({ isNeeded = false, startsAt = 0 } = {}) {
    const attempts = new AttemptLimits();
    attempts.setNeeded(isNeeded);
    let now = startsAt;
    /** The seconds at which attempts are made when each of them is made as soon as it may be. */
    const make = (count: number, after = (_now: number) => {}) =>
        Array.from({ length: count }, () => {
            now += attempts.pause(now);
            attempts.attempt(now);
            after(now);
            return now / 1000;
        });
    return { attempts, make, now: () => now };
}

test("the pause grows to 16 seconds while nothing connects", () => {
    expect(limits().make(9)).toEqual([0, 1, 4, 8, 16, 32, 48, 64, 80]);
});

test("the growing pause counts from the beginning of the present second", () => {
    expect(limits({ startsAt: 100_900 }).make(6)).toEqual([100.9, 101.9, 104.9, 108.9, 116, 132]);
});

test("a connection ends the growing pause, but not the limits", () => {
    const { attempts, make } = limits();
    expect(make(7, () => attempts.connected())).toEqual([0, 1, 4, 8, 9, 12, 16]);
});

test("while the session is needed there are up to four attempts a second and five in five seconds", () => {
    expect(limits({ isNeeded: true }).make(11)).toEqual([0, 0, 0, 0, 1, 5, 5, 5, 5, 6, 10]);
});

test("a session that becomes needed forgets the pauses from before, once", () => {
    const { attempts, make, now } = limits();
    make(6);
    expect(attempts.pause(now())).toBe(16_000);
    attempts.setNeeded(true);
    expect(attempts.pause(now())).toBe(0);
    make(5);
    attempts.setNeeded(true);
    expect(attempts.pause(now())).toBeGreaterThan(0);
    attempts.setNeeded(false);
    attempts.setNeeded(true);
    expect(attempts.pause(now())).toBe(0);
    attempts.setNeeded(false);
    make(1);
    expect(attempts.pause(now())).toBeLessThanOrEqual(8000);
});

test("attempts of a session that is needed do not lengthen the pauses of later", () => {
    const { attempts, make, now } = limits({ isNeeded: true });
    make(5);
    attempts.setNeeded(false);
    expect(attempts.pause(now())).toBe(0);
});

test("a server that has too many connections is left alone, whoever needs the session", () => {
    const { attempts, make, now } = limits({ isNeeded: true });
    expect(make(6, (at) => attempts.flooded(at))).toEqual([0, 1, 4, 8, 9, 12]);
    attempts.setNeeded(false);
    attempts.setNeeded(true);
    expect(attempts.pause(now())).toBe(4000);
});
