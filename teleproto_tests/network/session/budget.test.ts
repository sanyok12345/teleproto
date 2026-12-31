import { expect, test, vi } from "vitest";
import { knownSalts, openSession, pass, question, stopTheClock } from "../openSession";

stopTheClock();

test("a thousand requests at once take one turn of the event loop and two packets", async () => {
    const { server, session } = await openSession({}, { salts: knownSalts() });
    await pass(10);
    server.forgetWhatWasSeen();
    const setImmediate = vi.spyOn(globalThis, "setImmediate");
    const asked = Promise.all(Array.from({ length: 1000 }, () => session.send(question())));
    expect(setImmediate.mock.calls.length).toBeLessThanOrEqual(2);
    await pass(5);
    expect([(await asked).length, server.packets.length <= 2]).toEqual([1000, true]);
});

test("an idle session wakes up only for its pings", async () => {
    const { server } = await openSession({}, { salts: knownSalts() });
    await pass(10);
    server.forgetWhatWasSeen();
    const [setTimeout, setInterval] = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    await pass(3_600_000);
    const pings = server.seen("PingDelayDisconnect").length;
    expect([pings >= 55 && pings <= 60, setTimeout.mock.calls.length <= pings + 5, setInterval.mock.calls.length]).toEqual([true, true, 0]);
});
