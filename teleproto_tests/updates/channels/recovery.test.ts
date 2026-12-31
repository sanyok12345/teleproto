import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { TelegramClient } from "../../../teleproto";
import { UpdateManager } from "../../../teleproto/client/updates/UpdateManager";
import { UpdateConnectionState } from "../../../teleproto/network";
import { Api } from "../../../teleproto/tl";
import { channel, channelMessage, dialog, message, serverState, short } from "../objects";
import { differences, fakeClient, ids, running } from "../running";

afterEach(() => void vi.useRealTimers());

test("recovers a channel gap through getChannelDifference and keeps the order", async () => {
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetChannelDifference) {
            assert.equal(request.pts, 50);
            return new Api.updates.ChannelDifference({
                final: true,
                pts: 52,
                newMessages: [message(51, channel(7)), message(52, channel(7))],
                otherUpdates: [],
                chats: [],
                users: [],
            });
        }
    });
    fake.manager.onUpdates(short(channelMessage(7, 50, 50)));
    fake.manager.onUpdates(short(channelMessage(7, 52, 52)));
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(ids(fake.delivered), [50, 51, 52]);
    assert.equal(differences(fake.requests).length, 1);
    assert.equal((fake.delivered[1] as { missed?: boolean }).missed, true);
});

test("the gaps of many channels are filled at once, their history is read at the interval of the polls", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const askedAt: Record<string, number[]> = {};
    const { client } = fakeClient((request) => {
        (askedAt[request.className] ??= []).push(Date.now() - 1_000_000);
        if (request instanceof Api.messages.GetHistory) return new Api.messages.ChannelMessages({ pts: 90, count: 0, messages: [], topics: [], chats: [], users: [] });
        const channelId = Number(((request as Api.updates.GetChannelDifference).channel as Api.InputChannel).channelId);
        return new Api.updates.ChannelDifferenceTooLong({ final: true, dialog: dialog(channelId, 90, 90), messages: [message(90, channel(channelId))], chats: [], users: [] });
    }, undefined, 100);
    const manager = new UpdateManager(Object.assign(client, { _channelPollRequestInterval: 250 }) as unknown as TelegramClient);
    manager.start();
    await manager.ensureState();
    for (const channelId of [1, 2, 3]) {
        manager.onUpdates(short(channelMessage(channelId, 50, 50)));
        manager.onUpdates(short(channelMessage(channelId, 90, 90)));
    }
    await vi.advanceTimersByTimeAsync(2000);
    assert.deepEqual(askedAt, { "updates.GetChannelDifference": [0, 0, 0], "messages.GetHistory": [250, 500, 750] });
    manager.stop();
});

test("a spacing longer than the default holds for missed updates too", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const askedAt: number[] = [];
    const { client } = fakeClient(() => {
        askedAt.push(Date.now() - 1_000_000);
        return new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 90 });
    });
    const manager = new UpdateManager(Object.assign(client, { _channelPollRequestInterval: 1000 }) as unknown as TelegramClient);
    manager.start();
    await manager.ensureState();
    for (const channelId of [1, 2, 3]) {
        manager.onUpdates(short(channelMessage(channelId, 50, 50)));
        manager.onUpdates(short(channelMessage(channelId, 90, 90)));
    }
    await vi.advanceTimersByTimeAsync(3000);
    assert.deepEqual(askedAt, [0, 1000, 2000]);
    manager.stop();
});

test("polls a watched channel at the server timeout", async () => {
    const fake = await running((request) => {
        if (request instanceof Api.messages.GetPeerDialogs) {
            return new Api.messages.PeerDialogs({ dialogs: [dialog(7, 50, 9)], messages: [], chats: [], users: [], state: serverState() });
        }
        if (request instanceof Api.updates.GetChannelDifference) {
            return new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 50, timeout: 30 });
        }
    });
    await fake.manager.watchChannel("7", new Api.InputChannel({ channelId: bigInt(7), accessHash: bigInt(1) }));
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(differences(fake.requests).length, 1);
    await vi.advanceTimersByTimeAsync(29_999);
    assert.equal(differences(fake.requests).length, 1);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(differences(fake.requests).length, 2);
    assert.equal(fake.saved()?.channelMessageIds?.["7"], 9);
    fake.manager.stop();
});

test("backs off a failing channel difference instead of retrying at once", async () => {
    let calls = 0;
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetChannelDifference) {
            calls++;
            if (calls === 1) throw new Error("INTERNAL");
            return new Api.updates.ChannelDifference({
                final: true,
                pts: 52,
                newMessages: [message(51, channel(7)), message(52, channel(7))],
                otherUpdates: [],
                chats: [],
                users: [],
            });
        }
    });
    fake.manager.onUpdates(short(channelMessage(7, 50, 50)));
    fake.manager.onUpdates(short(channelMessage(7, 52, 52)));
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(calls, 1);
    await vi.advanceTimersByTimeAsync(700);
    assert.equal(calls, 1);
    await vi.advanceTimersByTimeAsync(600);
    assert.equal(calls, 2);
    assert.deepEqual(ids(fake.delivered), [50, 51, 52]);
});

const channelDifference = (channelId: number) =>
    new Api.updates.ChannelDifference({
        final: true,
        pts: 52,
        newMessages: [message(51, channel(channelId)), message(52, channel(channelId))],
        otherUpdates: [],
        chats: [],
        users: [],
    });

const deliveredIn = (updates: unknown[], channelId: number) =>
    ids(updates.filter((update) => ((update as { message?: Api.Message }).message?.peerId as Api.PeerChannel).channelId.equals(channelId)));

test("channels without an answer do not hold back the others and recover later", async () => {
    let answering = false;
    const fake = await running((request) => {
        if (!(request instanceof Api.updates.GetChannelDifference)) return;
        const channelId = Number((request.channel as Api.InputChannel).channelId);
        return answering || channelId === 3 ? channelDifference(channelId) : new Promise(() => {});
    });
    for (const channelId of [1, 2, 3]) {
        fake.manager.onUpdates(short(channelMessage(channelId, 50, 50)));
        fake.manager.onUpdates(short(channelMessage(channelId, 52, 52)));
    }
    await vi.advanceTimersByTimeAsync(1000);
    assert.deepEqual([1, 2, 3].map((channelId) => deliveredIn(fake.delivered, channelId)), [[50], [50], [50, 51, 52]]);
    answering = true;
    await vi.advanceTimersByTimeAsync(125_000);
    assert.deepEqual([1, 2].map((channelId) => deliveredIn(fake.delivered, channelId)), [[50, 51, 52], [50, 51, 52]]);
});

test("a failed channel is asked again as soon as the connection is back", async () => {
    let online = false;
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetDifference) return new Api.updates.DifferenceEmpty({ date: 1, seq: 5 });
        if (!online) throw new Error("offline");
        return channelDifference(7);
    });
    fake.manager.onUpdates(short(channelMessage(7, 50, 50)));
    fake.manager.onUpdates(short(channelMessage(7, 52, 52)));
    await vi.advanceTimersByTimeAsync(200_000);
    online = true;
    await fake.manager.catchUp();
    await vi.advanceTimersByTimeAsync(300);
    assert.deepEqual(ids(fake.delivered), [50, 51, 52]);
});

test("only the update manager repeats a failed channel request", async () => {
    const fake = await running(() => channelDifference(7));
    const options = vi.spyOn(fake.client, "invoke");
    fake.manager.onUpdates(short(channelMessage(7, 50, 50)));
    fake.manager.onUpdates(short(channelMessage(7, 52, 52)));
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(options.mock.calls.map(([request, , { maxRetryCount }]) => [request.className, maxRetryCount]), [
        ["updates.GetChannelDifference", 0],
    ]);
});

test("a channel that lags behind its own posts is asked with growing pauses", async () => {
    let known = 50;
    const askedAt: number[] = [];
    const fake = await running((request) => {
        const { pts } = request as Api.updates.GetChannelDifference;
        askedAt.push((Date.now() - 1_000_000) / 1000);
        if (known === pts) return new Api.updates.ChannelDifferenceEmpty({ final: true, pts });
        return new Api.updates.ChannelDifference({ final: true, pts: known, newMessages: [message(51, channel(7))], otherUpdates: [], chats: [], users: [] });
    });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    fake.manager.receive(short(channelMessage(7, 50, 50)));
    fake.manager.receive(short(channelMessage(7, 52, 52)));
    await vi.advanceTimersByTimeAsync(13_000);
    assert.deepEqual(askedAt, [0, 1, 3, 7, 12]);
    known = 51;
    await vi.advanceTimersByTimeAsync(5000);
    assert.deepEqual([ids(fake.delivered), askedAt.length], [[50, 51, 52], 6]);
    askedAt.length = 0;
    known = 52;
    fake.manager.receive(short(channelMessage(7, 54, 54)));
    await vi.advanceTimersByTimeAsync(2000);
    assert.equal(askedAt.length, 2);
    vi.mocked(Math.random).mockRestore();
    fake.manager.stop();
});

test("posts of a channel that was quiet before the line broke are fetched with one request", async () => {
    const LAST_DATE = 5000;
    const post = (id: number, date: number) => new Api.Message({ id, peerId: channel(9), date, message: `m${id}` });
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetDifference) {
            assert.equal(request.date, LAST_DATE);
            const state = Object.assign(serverState(), { date: LAST_DATE + 60 });
            const otherUpdates = [new Api.UpdateChannelTooLong({ channelId: bigInt(9), pts: 500 })];
            return new Api.updates.Difference({ newMessages: [], newEncryptedMessages: [], otherUpdates, chats: [], users: [], state });
        }
        const newMessages = [post(1, LAST_DATE - 9), post(2, LAST_DATE + 9)];
        return new Api.updates.ChannelDifference({ final: true, pts: 500, newMessages, otherUpdates: [], chats: [], users: [] });
    });
    fake.manager.state = { pts: 100, qts: 10, date: LAST_DATE, seq: 5 };
    fake.manager.receive(new UpdateConnectionState(UpdateConnectionState.disconnected));
    fake.manager.receive(new Api.Updates({ updates: [], users: [], chats: [], date: LAST_DATE + 50, seq: 6 }));
    await fake.manager.catchUp();
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(ids(fake.delivered.filter((update) => !(update instanceof UpdateConnectionState))), [2]);
    assert.deepEqual(differences(fake.requests).map(({ pts, limit }) => [pts, limit]), [[410, 100]]);
    fake.manager.stop();
});
