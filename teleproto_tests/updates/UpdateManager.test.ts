import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { UpdateManager } from "../../teleproto/client/updates/UpdateManager";
import type { StoredUpdateState } from "../../teleproto/sessions/Abstract";
import { TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { UpdateGap } from "../../teleproto/client/updates/UpdateGap";
import { TypeNotFoundError } from "../../teleproto/errors";
import type { Session } from "../../teleproto/network/session/Session";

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
    await vi.advanceTimersByTimeAsync(124_999);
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

test("saving the state takes a small share of the time however slow the storage is", async () => {
    vi.useFakeTimers();
    const { client } = fakeClient(() => new Api.updates.DifferenceEmpty({ date: 1, seq: 5 }));
    const savedAt: number[] = [];
    let tookMs = 10;
    client.session.setUpdateState = () => {
        savedAt.push(Date.now());
        vi.setSystemTime(Date.now() + tookMs);
    };
    const manager = new UpdateManager(client as unknown as TelegramClient);
    manager.start();
    manager.state = { pts: 100, qts: 10, date: 1, seq: 5 };
    for (let i = 0; i < 100; i++) {
        manager.saveState();
        await vi.advanceTimersByTimeAsync(10);
    }
    const [first, second, third] = savedAt;
    assert.deepEqual([second - first, third - second], [210, 210]);
    tookMs = 500;
    savedAt.length = 0;
    for (let i = 0; i < 400; i++) {
        manager.saveState();
        await vi.advanceTimersByTimeAsync(10);
    }
    assert.equal(savedAt[2] - savedAt[1], 1500);
    manager.stop();
});

test("updates that move no position do not save the state", async () => {
    const fake = await running(() => new Api.updates.DifferenceEmpty({ date: 1, seq: 5 }));
    await vi.advanceTimersByTimeAsync(1000);
    const save = vi.spyOn(fake.client.session, "setUpdateState");
    const userId = bigInt(1);
    const online = new Api.UpdateUserStatus({ userId, status: new Api.UserStatusOnline({ expires: 1 }) });
    const typing = new Api.UpdateChannelUserTyping({ channelId: bigInt(7), fromId: new Api.PeerUser({ userId }), action: new Api.SendMessageTypingAction() });
    for (const update of [online, typing]) fake.manager.onUpdates(short(update));
    assert.deepEqual(fake.delivered.slice(-2), [online, typing]);
    assert.equal(vi.getTimerCount(), 0);
    fake.manager.onUpdates(short(channelMessage(7, 50, 50)));
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(save.mock.calls.length, 1);
    assert.deepEqual(fake.saved()?.channels, { 7: 50 });
});

test("a gap is filled in time while only updates without a position arrive", async () => {
    const fake = await running(() => new Api.updates.DifferenceEmpty({ date: 1, seq: 5 }));
    const user = new Api.PeerUser({ userId: bigInt(5) });
    fake.manager.onUpdates(short(new Api.UpdateNewMessage({ message: message(9, user), pts: 103, ptsCount: 1 })));
    for (let tenth = 0; tenth < 7; tenth++) {
        assert.equal(fake.requests.length, 0);
        await vi.advanceTimersByTimeAsync(100);
        fake.manager.onUpdates(short(new Api.UpdateUserStatus({ userId: bigInt(5), status: new Api.UserStatusEmpty() })));
    }
    assert.deepEqual(fake.requests.map((request) => request.className), ["updates.GetDifference"]);
});

test("the state is not asked for again while the user is signing in", async () => {
    vi.useFakeTimers();
    const refusal = Object.assign(new Error("2FA is enabled"), { code: 401, errorMessage: "SESSION_PASSWORD_NEEDED" });
    const states: (() => unknown)[] = [
        () => {
            throw refusal;
        },
        () => serverState(),
    ];
    const fake = fakeClient(() => undefined, undefined, 0, () => states.shift()!());
    fake.manager.start();
    await fake.manager.ensureState();
    await vi.advanceTimersByTimeAsync(120_000);
    assert.equal(states.length, 1);
    await fake.manager.catchUp();
    assert.equal(fake.manager.state?.pts, 100);
    fake.manager.stop();
});

const unreadable = () => new TypeNotFoundError(0xdeadbeef, Buffer.alloc(4));
const gaps = (updates: unknown[]) => updates.filter((update): update is UpdateGap => update instanceof UpdateGap).map(({ previousPts, pts }) => [previousPts, pts]);

test("missed updates that cannot be read are skipped and announced as a gap", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const unread = () => {
        throw unreadable();
    };
    const fake = fakeClient(unread, { pts: 100, qts: 0, date: 1, seq: 5, channels: {} }, 0, () => serverState(400));
    fake.manager.start();
    await fake.manager.ensureState();
    fake.manager.receive(short(priv(401, 401)));
    assert.deepEqual([ids(fake.delivered), gaps(fake.delivered), fake.manager.state?.pts], [[401], [[100, 400]], 401]);
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(fake.requests.length, 1);
    fake.manager.stop();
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

test("the state is asked for every five seconds at most while updates wait for it", async () => {
    vi.useFakeTimers();
    let asked = 0;
    let wait = 0;
    const fake = fakeClient(() => undefined, undefined, 0, () => {
        asked++;
        throw Object.assign(new Error("refused"), { seconds: wait || undefined });
    });
    fake.manager.start();
    const receive = async (seconds: number) => {
        for (let i = 0; i < seconds * 10; i++) {
            fake.manager.onUpdates(short(new Api.UpdateNewMessage({ message: message(1, channel(1)), pts: 101, ptsCount: 1 })));
            await vi.advanceTimersByTimeAsync(100);
        }
    };
    await receive(21);
    assert.equal(asked, 5);
    wait = 300;
    await receive(5);
    const before = asked;
    await receive(280);
    assert.equal(asked, before);
    await receive(30);
    assert.ok(asked > before);
    fake.manager.stop();
    assert.equal(vi.getTimerCount(), 0);
});

test("a typing update does not cancel the next request for the state", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const fake = fakeClient(() => undefined, undefined, 0, () => {
        if (++asked === 1) throw new Error("refused");
        return serverState();
    });
    fake.manager.start();
    await fake.manager.ensureState();
    fake.manager.onUpdates(short(new Api.UpdateUserTyping({ userId: bigInt(1), action: new Api.SendMessageTypingAction() })));
    await vi.advanceTimersByTimeAsync(5000);
    assert.deepEqual([asked, fake.manager.state?.pts], [2, 100]);
    fake.manager.stop();
});

test("a client whose connection was given up does not keep the process alive", async () => {
    vi.useFakeTimers();
    const fake = fakeClient(() => undefined);
    fake.manager.start();
    fake.manager.state = { pts: 100, qts: 10, date: 1, seq: 5 };
    fake.client.invoke = () => Promise.reject(new Error("Cannot send requests while disconnected"));
    Object.assign(fake.client, { _sender: { userDisconnected: true } });
    const timers: NodeJS.Timeout[] = [];
    const schedule = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number) => {
        const timer = schedule(callback, ms);
        timers.push(timer);
        return timer;
    }) as never);
    await fake.manager.catchUp();
    vi.mocked(globalThis.setTimeout).mockRestore();
    assert.ok(timers.length > 0);
    assert.ok(timers.every((timer) => !timer.hasRef()));
    fake.manager.stop();
});

const reset = () => new Api.UpdatePtsChanged();
const priv = (id: number, pts: number) => new Api.UpdateNewMessage({ message: message(id, new Api.PeerUser({ userId: bigInt(1) })), pts, ptsCount: 1 });

test("a position the server gave up is read anew", async () => {
    let current = 100;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(() => undefined, undefined, 0, () => serverState(current));
    fake.manager.start();
    await fake.manager.ensureState();
    current = 2;
    fake.manager.receive(short(reset()));
    await vi.advanceTimersByTimeAsync(10);
    fake.manager.receive(short(priv(3, 3)));
    await vi.advanceTimersByTimeAsync(10);
    assert.deepEqual([fake.manager.state?.pts, ids(fake.delivered)], [3, [3]]);
});

test("a server that lags behind its own updates is asked with growing pauses", async () => {
    let known = 100;
    const askedAt: number[] = [];
    const fake = await running((request) => {
        const { pts, ptsLimit } = request as Api.updates.GetDifference;
        if (!ptsLimit) askedAt.push((Date.now() - 1_000_000) / 1000);
        if (known === pts) return new Api.updates.DifferenceEmpty({ date: 1, seq: 5 });
        const newMessages = Array.from({ length: known - pts }, (_, index) => priv(pts + index + 1, 0).message);
        return new Api.updates.Difference({ newMessages, newEncryptedMessages: [], otherUpdates: [], chats: [], users: [], state: serverState(known) });
    });
    fake.manager.receive(short(priv(105, 105)));
    await vi.advanceTimersByTimeAsync(20_000);
    assert.deepEqual(askedAt, [0.7, 1.7, 3.7, 7.7, 12.7, 17.7]);
    known = 104;
    await vi.advanceTimersByTimeAsync(5000);
    assert.deepEqual(ids(fake.delivered), [101, 102, 103, 104, 105]);
    fake.manager.receive(short(priv(108, 108)));
    await vi.advanceTimersByTimeAsync(2000);
    assert.equal(askedAt.length, 9);
    fake.manager.stop();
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

test("updates that still arrive do not hide that the login was refused", async () => {
    const fake = await running(() => undefined);
    Object.assign(fake.client.updates, { authorizationError: new Error("refused") });
    for (let minute = 1; minute <= 7; minute++) {
        await vi.advanceTimersByTimeAsync(60_000);
        fake.manager.receive(short(new Api.UpdateUserTyping({ userId: bigInt(1), action: new Api.SendMessageTypingAction() })));
    }
    assert.equal(fake.manager.isStale(), true);
});

test("a storage that refuses to forget the state does not stop a new sign-in", async () => {
    const fake = await running(() => undefined);
    fake.client.session.setUpdateState = () => {
        throw new Error("read only");
    };
    fake.manager.reset();
    assert.equal(fake.manager.state, undefined);
});

test("a single missing update is asked for without a limit on the way to it", async () => {
    const fake = await running(() => new Api.updates.DifferenceEmpty({ date: 1, seq: 5 }));
    fake.manager.receive(short(priv(2, 102)));
    await vi.advanceTimersByTimeAsync(60);
    const [request] = fake.requests as Api.updates.GetDifference[];
    assert.deepEqual([request.pts, request.ptsLimit, request.ptsTotalLimit], [100, 1, undefined]);
});

test("answers to own requests do not hide that the server sends nothing", async () => {
    const fake = await running(() => undefined);
    const channelId = 7;
    for (let minute = 1; minute <= 7; minute++) {
        await vi.advanceTimersByTimeAsync(60_000);
        fake.manager.onUpdates(short(channelMessage(channelId, minute, minute)), true, new Api.updates.GetState());
    }
    assert.equal(fake.manager.isStale(), true);
    fake.manager.onUpdates(short(channelMessage(channelId, 8, 8)));
    assert.equal(fake.manager.isStale(), false);
});

test("new settings are read however the server announces them", async () => {
    const fake = await running(() => undefined);
    const reload = vi.fn(async () => {});
    fake.client._reloadConfig = reload;
    fake.manager.receive(short(new Api.UpdateConfig()));
    fake.manager.receive(short(new Api.UpdateDcOptions({ dcOptions: [] })));
    fake.manager.receive(new Api.Updates({ updates: [new Api.UpdateConfig()], users: [], chats: [], date: 1, seq: 0 }));
    assert.equal(reload.mock.calls.length, 3);
});

test("a client without a state looks again some minutes after its login was refused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(() => undefined, undefined, 0, () => {
        throw new Error("AUTH_KEY_UNREGISTERED");
    });
    fake.client.updates._suspendAuthorization = () => Boolean(Object.assign(fake.client.updates, { authorizationError: new Error("refused") }));
    fake.manager.start();
    assert.equal(fake.manager.isStale(), false);
    await fake.manager.ensureState();
    assert.equal(fake.manager.isStale(), false);
    await vi.advanceTimersByTimeAsync(361_000);
    assert.equal(fake.manager.isStale(), true);
});

test("the people of an answer are saved once", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const person = new Api.User({ id: bigInt(5), accessHash: bigInt(6), firstName: "Ann" });
    const from = new Api.PeerUser({ userId: person.id });
    const answers = new Map<string, unknown>([
        ["messages.SendMessage", new Api.Updates({ updates: [], users: [person], chats: [], date: 1, seq: 0 })],
        ["updates.GetDifference", new Api.updates.Difference({ newMessages: [message(1, from)], newEncryptedMessages: [], otherUpdates: [], chats: [], users: [person], state: serverState(101) })],
    ]);
    const answer = (state: { request: Api.AnyRequest; resolve(value: unknown): void }) => state.resolve(answers.get(state.request.className));
    client._sender = { addStateToQueue: answer } as unknown as Session;
    client._connectedDeferred.resolve();
    client.updateManager.start();
    client.updateManager.state = serverState();
    const save = vi.spyOn(client.session, "processEntities");
    const cache = vi.spyOn(client.entityCache, "add");
    const countOf = async (ask: () => Promise<unknown>) => {
        save.mockClear();
        cache.mockClear();
        await ask();
        return [save.mock.calls.length, cache.mock.calls.length];
    };
    const send = new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "", randomId: bigInt(1) });
    assert.deepEqual(await countOf(() => client.invoke(send)), [1, 1]);
    assert.deepEqual(await countOf(() => client.updateManager.catchUp()), [1, 1]);
    const incoming = new Api.Updates({ updates: [], users: [person], chats: [], date: 1, seq: 0 });
    assert.deepEqual(await countOf(async () => client.updateManager.receive(incoming)), [1, 1]);
    assert.ok(client.entityCache.has(5));
    client.updateManager.stop();
});
