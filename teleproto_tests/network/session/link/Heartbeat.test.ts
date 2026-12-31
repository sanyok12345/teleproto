import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Heartbeat, type HeartbeatOptions, type Pace } from "../../../../teleproto/network/session/link/Heartbeat";

const PACES: Pace[] = ["idle", "busy", "active"];

beforeEach(() => void vi.spyOn(Math, "random").mockReturnValue(0.5));
afterEach(() => void vi.restoreAllMocks());

/** A connection that was opened at 0 and answered at 0. Idle times are longer by 2.5 seconds, half of what chance may add. */
function beating(options: Partial<HeartbeatOptions> = {}, hasAnswered = true) {
    const heartbeat = new Heartbeat({ pace: "active", ...options }, 0);
    if (hasAnswered) heartbeat.packetArrived(0);
    return heartbeat;
}

const forEveryPace = <T>(read: (pace: Pace) => T) => Object.fromEntries(PACES.map((pace) => [pace, read(pace)]));

test("how often a connection is pinged", () => {
    const pinged = (pace: Pace) => {
        const heartbeat = beating({ pace });
        expect([heartbeat.pingAt, heartbeat.mayPing(0)]).toEqual([-Infinity, true]);
        heartbeat.pinged(1n, {}, 1000);
        return heartbeat.pingAt - 1000;
    };
    expect(forEveryPace(pinged)).toEqual({ idle: 62_500, busy: 2000, active: 2000 });
});

test("a ping goes along with another packet after half of its time", () => {
    const firstAt = (pace: Pace) => {
        const heartbeat = beating({ pace });
        heartbeat.pinged(1n, {}, 0);
        let now = 0;
        while (!heartbeat.mayPing(now)) now += 500;
        return now;
    };
    expect(forEveryPace(firstAt)).toEqual({ idle: 33_000, busy: 1500, active: 1500 });
});

test("how long a silent connection is trusted", () => {
    expect(forEveryPace((pace) => beating({ pace }).deadAt)).toEqual({ idle: 137_500, busy: 7000, active: 5000 });
    expect(forEveryPace((pace) => beating({ pace }).disconnectDelayS)).toEqual({ idle: 139, busy: 139, active: 7 });
});

test("bytes of an unfinished packet are a sign of life, except where whole packets are needed", () => {
    const deadAt = (pace: Pace) => {
        const heartbeat = beating({ pace });
        heartbeat.bytesArrived(4000);
        return heartbeat.deadAt;
    };
    expect(forEveryPace(deadAt)).toEqual({ idle: 137_500, busy: 11_000, active: 5000 });
});

test("on a slow line everything takes longer", () => {
    const heartbeat = beating({ roundTripMs: 2000 });
    heartbeat.pinged(1n, {}, 0);
    expect([heartbeat.pingAt, heartbeat.deadAt, heartbeat.disconnectDelayS]).toEqual([4000, 10_000, 12]);
});

test("a connection made after a failure has ten seconds for its first answer, which tells the round trip", () => {
    const heartbeat = beating({ isDoubtful: true }, false);
    heartbeat.bytesArrived(2000);
    expect([heartbeat.deadAt, heartbeat.hasAnswered]).toEqual([10_000, false]);
    heartbeat.packetArrived(3000);
    expect([heartbeat.deadAt, heartbeat.hasAnswered]).toEqual([3000 + 13_750, true]);
    heartbeat.packetArrived(4000);
    expect(heartbeat.deadAt).toBe(4000 + 13_750);
});

test("a large packet gets time to leave: one second for 7 KB", () => {
    const heartbeat = beating();
    heartbeat.asked(70_000, 1000);
    expect([heartbeat.deadAt, heartbeat.isWaiting]).toEqual([11_000, true]);
    heartbeat.asked(7000, 2000);
    expect(heartbeat.deadAt).toBe(11_000);
    heartbeat.packetArrived(10_000);
    expect([heartbeat.deadAt, heartbeat.isWaiting]).toEqual([15_000, false]);
});

test.each<Pace>(["busy", "active"])("a connection that becomes %s has to answer a ping within two seconds", (pace) => {
    const heartbeat = beating({ pace: "idle" });
    heartbeat.pinged(1n, {}, 100);
    heartbeat.setPace(pace, 60_000);
    expect([heartbeat.pingAt, heartbeat.deadAt]).toEqual([-Infinity, 62_000]);
    heartbeat.bytesArrived(59_000);
    expect(heartbeat.deadAt).toBe(62_000);
    heartbeat.packetArrived(61_000);
    expect(heartbeat.deadAt).toBeGreaterThan(62_000);
});

test("a connection that becomes idle starts anew", () => {
    const heartbeat = beating();
    heartbeat.pinged(1n, {}, 4000);
    heartbeat.setPace("idle", 4500);
    expect([heartbeat.pingAt, heartbeat.deadAt]).toEqual([-Infinity, 4500 + 137_500]);
    heartbeat.pinged(2n, {}, 4500);
    heartbeat.setPace("idle", 9000);
    expect(heartbeat.pingAt).toBe(67_000);
});

test("after the program was held up one ping decides, not the time that has passed", () => {
    const heartbeat = beating();
    heartbeat.heldUp(600_000);
    expect([heartbeat.pingAt, heartbeat.deadAt, heartbeat.disconnectDelayS]).toEqual([-Infinity, 602_000, 139]);
});

test("a connection that has not answered yet is never judged by a time before it was opened", () => {
    const heartbeat = beating({ pace: "idle" }, false);
    heartbeat.setPace("active", 100);
    expect(heartbeat.deadAt).toBe(5000);
});

test("a refused ping leaves again at once, by its own ID or that of its container", () => {
    for (const [refused, isPing] of [[5n, true], [9n, true], [1n, false]] as const) {
        const heartbeat = beating();
        heartbeat.pinged(5n, { containerId: 9n }, 0);
        heartbeat.refused(refused);
        expect(heartbeat.pingAt).toBe(isPing ? -Infinity : 2000);
    }
});
