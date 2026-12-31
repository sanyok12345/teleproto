import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../../teleproto/tl";
import { channelMessage, short } from "../objects";
import { fakeClient, running } from "../running";

afterEach(() => void vi.useRealTimers());

test("updates that still arrive do not hide that the login was refused", async () => {
    const fake = await running(() => undefined);
    Object.assign(fake.client.updates, { authorizationError: new Error("refused") });
    for (let minute = 1; minute <= 7; minute++) {
        await vi.advanceTimersByTimeAsync(60_000);
        fake.manager.receive(short(new Api.UpdateUserTyping({ userId: bigInt(1), action: new Api.SendMessageTypingAction() })));
    }
    assert.equal(fake.manager.isStale(), true);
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

test("a client that hears nothing for some minutes asks for the state and is idle until the next update", async () => {
    const { client, manager } = await running(() => undefined);
    const invoke = vi.spyOn(client, "invoke");
    await vi.advanceTimersByTimeAsync(299_000);
    await manager.recoverIfStale();
    assert.deepEqual([manager.isActive, invoke.mock.calls.length], [true, 0]);
    await vi.advanceTimersByTimeAsync(62_000);
    await manager.recoverIfStale();
    assert.deepEqual([manager.isActive, invoke.mock.calls.map(([request]) => request.className)], [false, ["updates.GetState"]]);
    manager.receive(short(new Api.UpdateUserTyping({ userId: bigInt(1), action: new Api.SendMessageTypingAction() })));
    assert.equal(manager.isActive, true);
    manager.stop();
    assert.equal(manager.isActive, false);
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
