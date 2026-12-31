import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { TelegramClient } from "../../teleproto";
import { ChannelScheduler } from "../../teleproto/client/updates/channels/ChannelScheduler";
import { lookUpChat } from "../../teleproto/client/updates/delivery/lookUpChat";
import { steadyNow, toClockTime } from "../../teleproto/client/updates/steadyClock";
import { MemorySession } from "../../teleproto/sessions";
import { Api } from "../../teleproto/tl";
import { dialog, newMessage, serverState, short } from "./objects";
import { differences, running } from "./running";

const HOUR = 3_600_000;
const setClockBack = () => void vi.setSystemTime(Date.now() - HOUR);

afterEach(() => void vi.useRealTimers());

test("time goes on from where it was when the clock is set back", () => {
    vi.useFakeTimers({ now: 10 * HOUR });
    const before = steadyNow();
    setClockBack();
    vi.advanceTimersByTime(5000);
    expect([steadyNow() - before, toClockTime(steadyNow()), toClockTime(undefined)]).toEqual([0, Date.now(), undefined]);
    vi.advanceTimersByTime(5000);
    expect(steadyNow() - before).toBe(5000);
});

test("a gap is closed after at most twice its wait when the clock was set back", async () => {
    const fake = await running(() => new Api.updates.DifferenceEmpty({ date: 1, seq: 5 }));
    fake.manager.receive(short(newMessage(105, 105)));
    setClockBack();
    await vi.advanceTimersByTimeAsync(1400);
    expect(fake.requests.map(({ className }) => className)).toEqual(["updates.GetDifference"]);
    fake.manager.stop();
});

test("a watched channel is still asked after the clock was set back", async () => {
    const fake = await running((request) =>
        request instanceof Api.messages.GetPeerDialogs
            ? new Api.messages.PeerDialogs({ dialogs: [dialog(7, 50, 9)], messages: [], chats: [], users: [], state: serverState() })
            : new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 50, timeout: 30 })
    );
    await fake.manager.watchChannel("7", new Api.InputChannel({ channelId: bigInt(7), accessHash: bigInt(1) }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(differences(fake.requests)).toHaveLength(3);
    setClockBack();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(differences(fake.requests)).toHaveLength(6);
    expect(fake.manager.polling.channels[0].nextPollAt).toBe(Date.now() + 30_000);
    fake.manager.stop();
});

test("a pause asked for by the server is not longer after the clock was set back", async () => {
    vi.useFakeTimers({ now: 10 * HOUR });
    const scheduler = new ChannelScheduler(250, 10);
    const ask = vi.fn(async () => {});
    scheduler.start();
    scheduler.pause(5000);
    setClockBack();
    void scheduler.schedule("7", ask);
    expect(scheduler.state.pausedUntil).toBe(Date.now() + 5000);
    await vi.advanceTimersByTimeAsync(4999);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledTimes(1);
    scheduler.stop();
});

test("a chat that was not found is looked up again after half a minute", async () => {
    vi.useFakeTimers({ now: 10 * HOUR });
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "connected", "get").mockReturnValue(true);
    const ask = vi.spyOn(client, "getInputEntity").mockRejectedValue(new Error("nobody"));
    await lookUpChat(client, "later").catch(() => {});
    setClockBack();
    await lookUpChat(client, "later").catch(() => {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ask).toHaveBeenCalledTimes(1);
    await lookUpChat(client, "later").catch(() => {});
    expect(ask).toHaveBeenCalledTimes(2);
});

test("silence is noticed after the clock was set back", async () => {
    const { manager } = await running(() => undefined);
    expect(manager.isStale()).toBe(false);
    setClockBack();
    expect(manager.isStale()).toBe(true);
    await manager.recoverIfStale();
    expect(manager.isStale()).toBe(false);
    manager.stop();
});
