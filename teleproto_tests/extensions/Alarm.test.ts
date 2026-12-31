import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Alarm } from "../../teleproto/extensions/Alarm";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function alarm() {
    const startedAt = performance.now();
    const rung: number[] = [];
    const late: number[] = [];
    const ringing = new Alarm((lateMs) => {
        rung.push(Math.round((performance.now() - startedAt) / 10) * 10);
        late.push(lateMs);
    });
    return { rung, late, startedAt, ringIn: (ms: number) => ringing.ringBy(startedAt + ms), stop: () => ringing.stop() };
}

test("an alarm rings once, at the earliest of the times it was set to", async () => {
    const { rung, ringIn } = alarm();
    for (const ms of [500, 200, 300, Infinity]) ringIn(ms);
    await vi.advanceTimersByTimeAsync(1000);
    expect([rung, vi.getTimerCount()]).toEqual([[200], 0]);
    ringIn(1500);
    await vi.advanceTimersByTimeAsync(1000);
    expect(rung).toEqual([200, 1500]);
});

test("a stopped alarm does not ring and can be set again", async () => {
    const { rung, ringIn, stop } = alarm();
    ringIn(200);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    ringIn(300);
    await vi.advanceTimersByTimeAsync(1000);
    expect(rung).toEqual([300]);
});

test("a time that has passed means the next turn of the event loop, however often it is asked for", async () => {
    const { rung, ringIn } = alarm();
    const setImmediate = vi.spyOn(globalThis, "setImmediate");
    for (let i = 0; i < 100; i++) ringIn(-i);
    expect([rung, setImmediate.mock.calls.length]).toEqual([[], 1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(rung).toEqual([0]);
});

test("an alarm that is set in every turn of the event loop still rings", async () => {
    vi.useRealTimers();
    let isRung = false;
    const ringing = new Alarm(() => (isRung = true));
    await new Promise<void>((resolve) => {
        let turns = 0;
        const turn = () => {
            if (isRung || ++turns > 50) return resolve();
            setImmediate(turn);
            ringing.ringBy(performance.now() - 1);
        };
        turn();
    });
    expect(isRung).toBe(true);
});

test("an alarm rings after everything that has arrived was read, and says how late it is", async () => {
    vi.useRealTimers();
    const events: string[] = [];
    const server = net.createServer((socket) => {
        void new Alarm((lateMs) => events.push(lateMs > 20 ? "rings late" : "rings")).ringBy(performance.now() + 5);
        socket.write("bytes");
        const blockedUntil = performance.now() + 50;
        while (performance.now() < blockedUntil);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const client = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    client.on("data", () => events.push("read"));
    await vi.waitFor(() => expect(events).toHaveLength(2));
    client.destroy();
    server.close();
    expect(events).toEqual(["read", "rings late"]);
});
