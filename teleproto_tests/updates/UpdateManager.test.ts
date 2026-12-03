import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { UpdateManager } from "../../teleproto/client/updates/UpdateManager";
import type { StoredUpdateState } from "../../teleproto/sessions/Abstract";
import type { TelegramClient } from "../../teleproto/client/TelegramClient";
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

function fakeClient(handler: Handler, stored?: StoredUpdateState, backfill = 0) {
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
        _channelPollConcurrency: 2,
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
        api: { updates: { getState: async () => serverState() } },
        getInputEntity: async (peer: Api.PeerChannel) => new Api.InputPeerChannel({ channelId: peer.channelId, accessHash: bigInt(1) }),
        invoke: async (request: Api.AnyRequest) => {
            requests.push(request);
            return handler(request);
        },
    };
    const manager = new UpdateManager(client as unknown as TelegramClient);
    return { manager, delivered, requests, saved: () => saved };
}

const ids = (updates: unknown[]) =>
    updates.filter((update) => !(update instanceof UpdateGap)).map((update) => (update as { message?: { id: number } }).message?.id);
const differences = (requests: Api.AnyRequest[]) => requests.filter((request) => request instanceof Api.updates.GetChannelDifference) as Api.updates.GetChannelDifference[];

async function settle(t: TestContext, ms = 0) {
    for (let index = 0; index < 20; index++) await new Promise<void>((resolve) => setImmediate(resolve));
    if (ms) t.mock.timers.tick(ms);
    for (let index = 0; index < 20; index++) await new Promise<void>((resolve) => setImmediate(resolve));
}

async function running(t: TestContext, handler: Handler, stored?: StoredUpdateState, backfill = 0) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(handler, stored, backfill);
    fake.manager.start();
    await fake.manager.ensureState();
    await settle(t);
    return fake;
}

test("recovers a channel gap through getChannelDifference and keeps the order", async (t) => {
    const fake = await running(t, (request) => {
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
    await settle(t);
    assert.deepEqual(ids(fake.delivered), [50, 51, 52]);
    assert.equal(differences(fake.requests).length, 1);
    assert.equal((fake.delivered[1] as { missed?: boolean }).missed, true);
});

test("fetches the common difference after a gap stays open for 700 ms", async (t) => {
    const fake = await running(t, (request) => {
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
    await settle(t, 699);
    assert.equal(fake.requests.filter((request) => request instanceof Api.updates.GetDifference).length, 0);
    await settle(t, 1);
    assert.deepEqual(ids(fake.delivered), [1, 3]);
    assert.equal(fake.manager.state?.pts, 103);
});

test("polls a watched channel at the server timeout", async (t) => {
    const fake = await running(t, (request) => {
        if (request instanceof Api.messages.GetPeerDialogs) {
            return new Api.messages.PeerDialogs({ dialogs: [dialog(7, 50, 9)], messages: [], chats: [], users: [], state: serverState() });
        }
        if (request instanceof Api.updates.GetChannelDifference) {
            return new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 50, timeout: 30 });
        }
    });
    await fake.manager.watchChannel("7", new Api.InputChannel({ channelId: bigInt(7), accessHash: bigInt(1) }));
    await settle(t);
    assert.equal(differences(fake.requests).length, 1);
    await settle(t, 29_999);
    assert.equal(differences(fake.requests).length, 1);
    await settle(t, 1);
    assert.equal(differences(fake.requests).length, 2);
    assert.equal(fake.saved()?.channelMessageIds?.["7"], 9);
    fake.manager.stop();
});

test("skips a too long channel difference delivering only newer messages", async (t) => {
    const fake = await running(t, (request) => {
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
    await settle(t, 50);
    assert.deepEqual(ids(fake.delivered), [10, 30]);
    const gap = fake.delivered[fake.delivered.length - 1];
    assert.ok(gap instanceof UpdateGap);
    assert.equal(gap.complete, false);
    assert.equal(fake.saved()?.channels["7"], 400);
    assert.equal(fake.saved()?.channelMessageIds?.["7"], 30);
});

test("backfills a too long channel difference from the history", async (t) => {
    const history: Api.messages.GetHistory[] = [];
    const fake = await running(t, (request) => {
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
    await settle(t);
    const expected = [10];
    for (let id = 11; id <= 160; id++) expected.push(id);
    assert.deepEqual(ids(fake.delivered), expected);
    assert.deepEqual(history.map((request) => [request.offsetId, request.minId, request.limit]), [[161, 10, 100], [61, 10, 100]]);
    const gap = fake.delivered[fake.delivered.length - 1];
    assert.ok(gap instanceof UpdateGap);
    assert.equal(gap.recovered, 150);
    assert.equal(gap.complete, true);
});

test("backs off a failing channel difference instead of retrying at once", async (t) => {
    let calls = 0;
    const fake = await running(t, (request) => {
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
    await settle(t);
    assert.equal(calls, 1);
    await settle(t, 700);
    assert.equal(calls, 1);
    await settle(t, 600);
    assert.equal(calls, 2);
    assert.deepEqual(ids(fake.delivered), [50, 51, 52]);
});

test("resumes from the saved state and fetches what was missed", async (t) => {
    const stored: StoredUpdateState = { pts: 90, qts: 10, date: 1, seq: 5, channels: { 7: 40 }, channelMessageIds: { 7: 5 } };
    const fake = await running(t, (request) => {
        if (request instanceof Api.updates.GetDifference) {
            assert.equal(request.pts, 90);
            return new Api.updates.DifferenceEmpty({ date: 2, seq: 6 });
        }
    }, stored);
    assert.deepEqual(fake.manager.state, { pts: 90, qts: 10, date: 2, seq: 6 });
    await settle(t, 100);
    assert.deepEqual(fake.saved(), { pts: 90, qts: 10, date: 2, seq: 6, channels: { 7: 40 }, channelMessageIds: { 7: 5 } });
});
