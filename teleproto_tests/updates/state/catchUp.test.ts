import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import type { StoredUpdateState } from "../../../teleproto/sessions/Session";
import { Api } from "../../../teleproto/tl";
import { channel, message, newMessage, serverState, short, unreadable } from "../objects";
import { fakeClient, gaps, ids, running } from "../running";

afterEach(() => void vi.useRealTimers());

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

test("a single missing update is asked for without a limit on the way to it", async () => {
    const fake = await running(() => new Api.updates.DifferenceEmpty({ date: 1, seq: 5 }));
    fake.manager.receive(short(newMessage(2, 102)));
    await vi.advanceTimersByTimeAsync(60);
    const [request] = fake.requests as Api.updates.GetDifference[];
    assert.deepEqual([request.pts, request.ptsLimit, request.ptsTotalLimit], [100, 1, undefined]);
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

test("missed updates that cannot be read are skipped and announced as a gap", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const unread = () => {
        throw unreadable();
    };
    const fake = fakeClient(unread, { pts: 100, qts: 0, date: 1, seq: 5, channels: {} }, 0, () => serverState(400));
    fake.manager.start();
    await fake.manager.ensureState();
    fake.manager.receive(short(newMessage(401, 401)));
    assert.deepEqual([ids(fake.delivered), gaps(fake.delivered), fake.manager.state?.pts], [[401], [[100, 400]], 401]);
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(fake.requests.length, 1);
    fake.manager.stop();
});

test("a server that lags behind its own updates is asked with growing pauses", async () => {
    let known = 100;
    const askedAt: number[] = [];
    const fake = await running((request) => {
        const { pts, ptsLimit } = request as Api.updates.GetDifference;
        if (!ptsLimit) askedAt.push((Date.now() - 1_000_000) / 1000);
        if (known === pts) return new Api.updates.DifferenceEmpty({ date: 1, seq: 5 });
        const newMessages = Array.from({ length: known - pts }, (_, index) => newMessage(pts + index + 1, 0).message);
        return new Api.updates.Difference({ newMessages, newEncryptedMessages: [], otherUpdates: [], chats: [], users: [], state: serverState(known) });
    });
    fake.manager.receive(short(newMessage(105, 105)));
    await vi.advanceTimersByTimeAsync(20_000);
    assert.deepEqual(askedAt, [0.7, 1.7, 3.7, 7.7, 12.7, 17.7]);
    known = 104;
    await vi.advanceTimersByTimeAsync(5000);
    assert.deepEqual(ids(fake.delivered), [101, 102, 103, 104, 105]);
    fake.manager.receive(short(newMessage(108, 108)));
    await vi.advanceTimersByTimeAsync(2000);
    assert.equal(askedAt.length, 9);
    fake.manager.stop();
});

test("after an update that cannot be read the missed ones are asked for a second later, then with growing pauses", async () => {
    const askedAt: number[] = [];
    const { manager } = await running(() => {
        askedAt.push((Date.now() - 1_000_000) / 1000);
        if (askedAt.length === 2) throw Object.assign(new Error("INTERNAL"), { code: 500 });
        return new Api.updates.DifferenceEmpty({ date: 1, seq: 5 });
    });
    for (let i = 0; i < 3; i++) manager.catchUpLater();
    await vi.advanceTimersByTimeAsync(3000);
    assert.deepEqual(askedAt, [1]);
    manager.catchUpLater();
    await vi.advanceTimersByTimeAsync(4000);
    assert.deepEqual(askedAt, [1, 4, 6]);
    manager.stop();
    manager.catchUpLater();
    await vi.advanceTimersByTimeAsync(4000);
    assert.equal(askedAt.length, 3);
});

test("a later catch up asks for a state that is not known, and for nothing while the login is refused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const { client, manager, requests } = fakeClient(() => undefined);
    manager.start();
    manager.catchUpLater();
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(manager.state?.pts, 100);
    Object.assign(client.updates, { authorizationError: new Error("refused") });
    manager.catchUpLater();
    await vi.advanceTimersByTimeAsync(5000);
    assert.equal(requests.length, 0);
    manager.stop();
});

test("a channel heard from for the first time after an update that cannot be read is asked for the posts before", async () => {
    const post = (id: number) => Object.assign(message(id, channel(9)), { date: 5 });
    const { manager, delivered, requests } = await running((request) => {
        if (request instanceof Api.updates.GetDifference) return new Api.updates.DifferenceEmpty({ date: 9, seq: 5 });
        return new Api.updates.ChannelDifference({ final: true, pts: 51, newMessages: [post(50), post(51)], otherUpdates: [], chats: [], users: [] });
    });
    manager.catchUpLater();
    manager.receive(short(new Api.UpdateNewChannelMessage({ message: post(51), pts: 51, ptsCount: 1 })));
    await vi.advanceTimersByTimeAsync(1000);
    assert.deepEqual(requests.map(({ className }) => className), ["updates.GetChannelDifference", "updates.GetDifference"]);
    assert.deepEqual(ids(delivered), [50, 51]);
    manager.stop();
});
