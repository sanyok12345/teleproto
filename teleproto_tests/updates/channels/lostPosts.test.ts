import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { UpdateGap } from "../../../teleproto/client/updates/state/UpdateGap";
import { UpdateConnectionState } from "../../../teleproto/network";
import { Api } from "../../../teleproto/tl";
import { channel, channelMessage, dialog, message, serverState, short, unreadable } from "../objects";
import { differences, gaps, ids, running } from "../running";

afterEach(() => void vi.useRealTimers());

test("skips a too long channel difference delivering only newer messages", async () => {
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetChannelDifference) {
            return new Api.updates.ChannelDifferenceTooLong({
                final: true,
                dialog: dialog(7, 400, 30),
                messages: [message(30, channel(7))],
                chats: [],
                users: [],
            });
        }
    });
    fake.manager.onUpdates(short(channelMessage(7, 10, 50)));
    fake.manager.onUpdates(short(new Api.UpdateChannelTooLong({ channelId: bigInt(7), pts: 300 })));
    await vi.advanceTimersByTimeAsync(50);
    assert.deepEqual(ids(fake.delivered), [10, 30]);
    const gap = fake.delivered[fake.delivered.length - 1];
    assert.ok(gap instanceof UpdateGap);
    assert.equal(gap.complete, false);
    assert.equal(fake.saved()?.channels["7"], 400);
    assert.equal(fake.saved()?.channelMessageIds?.["7"], 30);
});

test("backfills a too long channel difference from the history", async () => {
    const history: Api.messages.GetHistory[] = [];
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetChannelDifference) {
            return new Api.updates.ChannelDifferenceTooLong({
                final: true,
                dialog: dialog(7, 400, 160),
                messages: [message(160, channel(7))],
                chats: [],
                users: [],
            });
        }
        if (request instanceof Api.messages.GetHistory) {
            history.push(request);
            const top = request.offsetId - 1;
            const bottom = Math.max(request.minId + 1, top - request.limit + 1);
            const messages = [];
            for (let id = top; id >= bottom; id--) messages.push(message(id, channel(7)));
            return new Api.messages.ChannelMessages({ pts: 400, count: messages.length, messages, topics: [], chats: [], users: [] });
        }
    }, undefined, 500);
    fake.manager.onUpdates(short(channelMessage(7, 10, 50)));
    fake.manager.onUpdates(short(new Api.UpdateChannelTooLong({ channelId: bigInt(7), pts: 300 })));
    await vi.advanceTimersByTimeAsync(0);
    const expected = [10];
    for (let id = 11; id <= 160; id++) expected.push(id);
    assert.deepEqual(ids(fake.delivered), expected);
    assert.deepEqual(history.map((request) => [request.offsetId, request.minId, request.limit]), [[161, 10, 100], [61, 10, 100]]);
    const gap = fake.delivered[fake.delivered.length - 1];
    assert.ok(gap instanceof UpdateGap);
    assert.equal(gap.recovered, 150);
    assert.equal(gap.complete, true);
});

test("a channel goes on after posts that cannot be read", async () => {
    const fake = await running((request) => {
        const { pts } = request as Api.updates.GetChannelDifference;
        if (pts > 1) throw unreadable();
        return new Api.updates.ChannelDifferenceTooLong({ final: true, dialog: dialog(7, 52, 52), messages: [], chats: [], users: [] });
    });
    fake.manager.onUpdates(short(channelMessage(7, 50, 50)));
    fake.manager.onUpdates(short(channelMessage(7, 52, 52)));
    await vi.advanceTimersByTimeAsync(0);
    fake.manager.onUpdates(short(channelMessage(7, 53, 53)));
    assert.deepEqual([ids(fake.delivered), gaps(fake.delivered)], [[50, 53], [[50, 52]]]);
});

test("a watched channel moves to its present after a post that cannot be read", async () => {
    let isBad = false;
    const fake = await running((request) => {
        if (request instanceof Api.messages.GetPeerDialogs) {
            return new Api.messages.PeerDialogs({ dialogs: [dialog(7, 50, 50)], messages: [], chats: [], users: [], state: serverState() });
        }
        const { pts } = request as Api.updates.GetChannelDifference;
        if (pts === 1) return new Api.updates.ChannelDifferenceTooLong({ final: true, dialog: dialog(7, 55, 55), messages: [], chats: [], users: [] });
        if (isBad && pts < 55) throw unreadable();
        return new Api.updates.ChannelDifferenceEmpty({ final: true, pts, timeout: 1 });
    });
    await fake.manager.watchChannel("7", new Api.InputChannel({ channelId: bigInt(7), accessHash: bigInt(1) }));
    isBad = true;
    await vi.advanceTimersByTimeAsync(3000);
    assert.deepEqual([gaps(fake.delivered), fake.manager.channelPts("7")], [[[50, 55]], 55]);
    fake.manager.stop();
});

test("a watched channel is asked again when its last readable page allows it", async () => {
    const askedAt: number[] = [];
    const fake = await running((request) => {
        if (request instanceof Api.messages.GetPeerDialogs) {
            return new Api.messages.PeerDialogs({ dialogs: [dialog(7, 50, 50)], messages: [], chats: [], users: [], state: serverState() });
        }
        const { pts } = request as Api.updates.GetChannelDifference;
        if (pts === 1) return new Api.updates.ChannelDifferenceTooLong({ final: true, dialog: dialog(7, 55, 55), messages: [], chats: [], users: [] });
        if (pts === 51) throw unreadable();
        askedAt.push(Date.now() - 1_000_000);
        if (pts === 55) return new Api.updates.ChannelDifferenceEmpty({ final: true, pts, timeout: 3600 });
        return new Api.updates.ChannelDifference({ pts: 51, timeout: 30, newMessages: [message(51, channel(7))], otherUpdates: [], chats: [], users: [] });
    });
    void fake.manager.watchChannel("7", new Api.InputChannel({ channelId: bigInt(7), accessHash: bigInt(1) }));
    await vi.advanceTimersByTimeAsync(100_000);
    assert.deepEqual([askedAt, ids(fake.delivered)], [[0, 30_000], [51]]);
    fake.manager.stop();
});

const refusal = (errorMessage: string) => Object.assign(new Error(errorMessage), { errorMessage });

test("live posts go on in a channel that nobody lets be asked for the missed ones", async () => {
    const fake = await running(() => {
        throw refusal("CHANNEL_PRIVATE");
    });
    for (const pts of [50, 52, 53, 55]) {
        fake.manager.onUpdates(short(channelMessage(7, pts, pts)));
        await vi.advanceTimersByTimeAsync(0);
    }
    assert.deepEqual([ids(fake.delivered), fake.requests.length], [[50, 52, 53, 55], 2]);
});

test("a channel first heard from after an outage is asked for the missed posts once when nobody lets it be asked", async () => {
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetChannelDifference) throw refusal("CHANNEL_PRIVATE");
        return new Promise(() => {});
    });
    fake.manager.receive(new UpdateConnectionState(UpdateConnectionState.disconnected));
    void fake.manager.catchUp();
    for (const pts of [50, 51, 52]) {
        fake.manager.onUpdates(short(channelMessage(7, pts, pts)));
        await vi.advanceTimersByTimeAsync(0);
    }
    assert.deepEqual([ids(fake.delivered.slice(1)), differences(fake.requests).length], [[50, 51, 52], 1]);
    fake.manager.stop();
});

test("changes that one page has brought do not come again when the next page is refused", async () => {
    const deleted = (id: number, pts: number) => new Api.UpdateDeleteChannelMessages({ channelId: bigInt(7), messages: [id], pts, ptsCount: 1 });
    const fake = await running((request) => {
        if ((request as Api.updates.GetChannelDifference).pts > 50) throw refusal("CHANNEL_PRIVATE");
        return new Api.updates.ChannelDifference({ pts: 52, newMessages: [], otherUpdates: [deleted(1, 51), deleted(2, 52)], chats: [], users: [] });
    });
    for (const update of [channelMessage(7, 50, 50), deleted(2, 52), deleted(3, 53)]) fake.manager.onUpdates(short(update));
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(fake.delivered.slice(1).map((update) => (update as Api.UpdateDeleteChannelMessages).messages), [[1], [2], [3]]);
});

test("live posts go on in a channel whose access hash is unknown", async () => {
    const fake = await running(() => undefined);
    fake.client.getInputEntity = async () => {
        throw new Error("unknown");
    };
    for (const pts of [50, 52, 53, 55]) {
        fake.manager.onUpdates(short(channelMessage(7, pts, pts)));
        await vi.advanceTimersByTimeAsync(0);
    }
    assert.deepEqual([ids(fake.delivered), fake.requests.length], [[50, 52, 53, 55], 0]);
});
