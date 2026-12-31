import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { TelegramClient } from "../../../teleproto";
import { UpdateManager } from "../../../teleproto/client/updates/UpdateManager";
import { Api } from "../../../teleproto/tl";
import { channelMessage, short } from "../objects";
import { fakeClient, running } from "../running";

afterEach(() => void vi.useRealTimers());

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

test("a storage that refuses to forget the state does not stop a new sign-in", async () => {
    const fake = await running(() => undefined);
    fake.client.session.setUpdateState = () => {
        throw new Error("read only");
    };
    fake.manager.reset();
    assert.equal(fake.manager.state, undefined);
});
