import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { UpdateManager } from "../../teleproto/client/updates/UpdateManager";
import type { StoredUpdateState } from "../../teleproto/sessions/Abstract";
import { TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { UpdateGap } from "../../teleproto/client/updates/UpdateGap";

type Handler = (request: Api.AnyRequest) => unknown;

const channel = (id: number) => new Api.PeerChannel({ channelId: bigInt(id) });
const message = (id: number, peer: Api.TypePeer) => new Api.Message({ id, peerId: peer, date: 1, message: `m${id}` });
const channelMessage = (channelId: number, id: number, pts: number) =>
    new Api.UpdateNewChannelMessage({ message: message(id, channel(channelId)), pts, ptsCount: 1 });
const short = (update: Api.TypeUpdate) => new Api.UpdateShort({ update, date: 1 });
const serverState = (pts = 100) => new Api.updates.State({ pts, qts: 10, date: 1, seq: 5, unreadCount: 0 });
const dialog = (channelId: number, pts: number, topMessage: number) =>
    new Api.Dialog({
        peer: channel(channelId),
        topMessage,
        readInboxMaxId: 0,
        readOutboxMaxId: 0,
        unreadCount: 0,
        unreadMentionsCount: 0,
        unreadReactionsCount: 0,
        unreadPollVotesCount: 0,
        notifySettings: new Api.PeerNotifySettings({}),
        pts,
    });

function fakeClient(handler: Handler, stored?: StoredUpdateState, backfill = 0, getState: () => unknown = serverState) {
    const delivered: unknown[] = [];
    const requests: Api.AnyRequest[] = [];
    let saved = stored;
    const log = { debug() {}, info() {}, warn() {}, error() {} };
    const client = {
        _log: log,
        _bot: false,
        _catchUp: true,
        _destroyed: false,
        _channelPollInterval: 1000,
        _channelPollRequestInterval: 0,
        _channelPollConcurrency: new TelegramClient(new MemorySession(), 1, "hash", {})._channelPollConcurrency,
        _channelGapBackfill: backfill,
        _entityCache: { add() {} },
        _reloadConfig: async () => {},
        _updateDispatcher: {
            dispatch: async (update: unknown) => {
                delivered.push(update);
            },
        },
        session: {
            processEntities: async () => {},
            getUpdateState: () => saved,
            setUpdateState: (state: StoredUpdateState | undefined) => {
                saved = state;
            },
        },
        updates: {
            authorizationError: undefined,
            _suspendAuthorization: () => false,
            _resume() {},
            _pause() {},
        },
        getInputEntity: async (peer: Api.PeerChannel) => new Api.InputPeerChannel({ channelId: peer.channelId, accessHash: bigInt(1) }),
        invoke: async (request: Api.AnyRequest, _dcId: undefined, { timeout }: { timeout: number; maxRetryCount?: number }) => {
            const isState = request instanceof Api.updates.GetState;
            if (!isState) requests.push(request);
            let timer: NodeJS.Timeout | undefined;
            const late = new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("no answer")), timeout);
            });
            const answer = async () => (isState ? getState() : handler(request));
            return Promise.race([answer(), late]).finally(() => clearTimeout(timer));
        },
    };
    const manager = new UpdateManager(client as unknown as TelegramClient);
    return { client, manager, delivered, requests, saved: () => saved };
}

const ids = (updates: unknown[]) =>
    updates.filter((update) => !(update instanceof UpdateGap)).map((update) => (update as { message?: { id: number } }).message?.id);
const differences = (requests: Api.AnyRequest[]) => requests.filter((request) => request instanceof Api.updates.GetChannelDifference) as Api.updates.GetChannelDifference[];

afterEach(() => {
    vi.useRealTimers();
});

async function running(handler: Handler, stored?: StoredUpdateState, backfill = 0) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(handler, stored, backfill);
    fake.manager.start();
    await fake.manager.ensureState();
    await vi.advanceTimersByTimeAsync(0);
    return fake;
}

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

test("fetches the common difference after a gap stays open for 700 ms", async () => {
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetDifference && request.ptsLimit === undefined) {
            return new Api.updates.Difference({
                newMessages: [message(1, new Api.PeerUser({ userId: bigInt(1) }))],
                newEncryptedMessages: [],
                otherUpdates: [],
                chats: [],
                users: [],
                state: serverState(102),
            });
        }
        throw new Error("no repair");
    });
    fake.manager.onUpdates(short(new Api.UpdateNewMessage({ message: message(3, new Api.PeerUser({ userId: bigInt(1) })), pts: 103, ptsCount: 1 })));
    await vi.advanceTimersByTimeAsync(699);
    assert.equal(fake.requests.filter((request) => request instanceof Api.updates.GetDifference).length, 0);
    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(ids(fake.delivered), [1, 3]);
    assert.equal(fake.manager.state?.pts, 103);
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

test("resumes from the saved state and fetches what was missed", async () => {
    const stored: StoredUpdateState = { pts: 90, qts: 10, date: 1, seq: 5, channels: { 7: 40 }, channelMessageIds: { 7: 5 } };
    const fake = await running((request) => {
        if (request instanceof Api.updates.GetDifference) {
            assert.equal(request.pts, 90);
            return new Api.updates.DifferenceEmpty({ date: 2, seq: 6 });
        }
    }, stored);
    assert.deepEqual(fake.manager.state, { pts: 90, qts: 10, date: 2, seq: 6 });
    await vi.advanceTimersByTimeAsync(100);
    assert.deepEqual(fake.saved(), { pts: 90, qts: 10, date: 2, seq: 6, channels: { 7: 40 }, channelMessageIds: { 7: 5 } });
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

test("a state request without an answer is repeated, and what came meanwhile is delivered", async () => {
    let calls = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(() => undefined, undefined, 0, () => (++calls === 1 ? new Promise(() => {}) : serverState(101)));
    fake.manager.start();
    fake.manager.onUpdates(short(new Api.UpdateNewMessage({ message: message(1, new Api.PeerUser({ userId: bigInt(1) })), pts: 101, ptsCount: 1 })));
    await vi.advanceTimersByTimeAsync(120_999);
    assert.equal(calls, 1);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(calls, 2);
    assert.deepEqual(ids(fake.delivered), [1]);
    assert.equal(fake.manager.state?.pts, 101);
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
