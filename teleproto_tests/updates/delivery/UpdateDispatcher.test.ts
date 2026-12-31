import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../../teleproto/tl";
import { UpdateDispatcher } from "../../../teleproto/client/updates/delivery/UpdateDispatcher";
import { EntityCache } from "../../../teleproto/entityCache";
import { CallbackQuery, type CallbackQueryEvent } from "../../../teleproto/events/CallbackQuery";
import type { EventBuilder } from "../../../teleproto/events/common";
import { UpdateGap } from "../../../teleproto/client/updates/state/UpdateGap";
import { TelegramClient } from "../../../teleproto";
import { NewMessage, type NewMessageEvent } from "../../../teleproto/events";
import { UpdateConnectionState } from "../../../teleproto/network";
import { MemorySession } from "../../../teleproto/sessions";

afterEach(() => void vi.useRealTimers());

const update = (chat: number, id: number) =>
    new Api.UpdateNewChannelMessage({
        message: new Api.Message({ id, peerId: new Api.PeerChannel({ channelId: bigInt(chat) }), date: 1, message: "" }),
        pts: 0,
        ptsCount: 0,
    });

function harness(mode: boolean | "chat") {
    const log: string[] = [];
    const gates = new Map<string, () => void>();
    const client = {
        _destroyed: false,
        _sequentialUpdates: mode,
        _eventBuilders: [],
        updates: {
            _dispatch: async (item: Api.UpdateNewChannelMessage) => {
                const name = `${item.message.peerId instanceof Api.PeerChannel ? item.message.peerId.channelId : ""}:${item.message.id}`;
                log.push(`start ${name}`);
                if (item.message.id === 1) await new Promise<void>((resolve) => gates.set(name, resolve));
                log.push(`end ${name}`);
            },
        },
    };
    return { dispatcher: new UpdateDispatcher(client as unknown as TelegramClient), log, gates };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("keeps the order within a chat and runs chats in parallel", async () => {
    const { dispatcher, log, gates } = harness("chat");
    const done = [dispatcher.dispatch(update(7, 1)), dispatcher.dispatch(update(7, 2)), dispatcher.dispatch(update(8, 3))];
    await tick();
    assert.deepEqual(log, ["start 7:1", "start 8:3", "end 8:3"]);
    gates.get("7:1")!();
    await Promise.all(done);
    assert.deepEqual(log, ["start 7:1", "start 8:3", "end 8:3", "end 7:1", "start 7:2", "end 7:2"]);
});

test("delivers everything one at a time in sequential mode", async () => {
    const { dispatcher, log, gates } = harness(true);
    const done = [dispatcher.dispatch(update(7, 1)), dispatcher.dispatch(update(8, 3))];
    await tick();
    assert.deepEqual(log, ["start 7:1"]);
    gates.get("7:1")!();
    await Promise.all(done);
    assert.deepEqual(log, ["start 7:1", "end 7:1", "start 8:3", "end 8:3"]);
});

test("clear resolves queued updates without delivering them", async () => {
    const { dispatcher, log, gates } = harness("chat");
    const done = [dispatcher.dispatch(update(7, 1)), dispatcher.dispatch(update(7, 2))];
    await tick();
    dispatcher.clear();
    gates.get("7:1")!();
    await Promise.all(done);
    assert.deepEqual(log, ["start 7:1", "end 7:1"]);
});

const query = (id: number) =>
    new Api.UpdateBotCallbackQuery({
        queryId: bigInt(id),
        userId: bigInt(9),
        peer: new Api.PeerUser({ userId: bigInt(9) }),
        msgId: id,
        chatInstance: bigInt(1),
        data: Buffer.from("x"),
    });

function newlyStarted(...builders: EventBuilder[]) {
    const seen: number[][] = builders.map(() => []);
    const client = {
        _destroyed: false,
        _sequentialUpdates: false,
        _entityCache: new EntityCache(),
        _eventBuilders: builders.map((builder, index) => [builder, (event: CallbackQueryEvent) => void seen[index].push(event.messageId)]),
        _log: { error: () => {} },
        updates: { _dispatch: async () => {} },
        getMe: async () => (client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) })),
        getInputEntity: vi.fn(async () => new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) })),
    } as any;
    return { dispatcher: new UpdateDispatcher(client as TelegramClient), client, seen };
}

test.each(Array.from({ length: 30 }, (_, ticks) => ticks))("every handler gets the first updates in order when they are %i ticks apart", async (ticks) => {
    const { dispatcher, seen } = newlyStarted(new CallbackQuery({}), new CallbackQuery({}), new CallbackQuery({ pattern: /x/ }));
    const done: Promise<void>[] = [];
    for (const item of [query(1), update(7, 9), query(2), query(3), update(7, 9), query(4)]) {
        done.push(dispatcher.dispatch(item));
        for (let i = 0; i < ticks; i++) await Promise.resolve();
    }
    await Promise.all(done);
    assert.deepEqual(seen, [[1, 2, 3, 4], [1, 2, 3, 4], [1, 2, 3, 4]]);
});

test("a handler whose chats cannot be found misses only the update that asked for them", async () => {
    const { dispatcher, client, seen } = newlyStarted(new CallbackQuery({ chats: ["someone"] }), new CallbackQuery({}));
    client.getInputEntity.mockRejectedValueOnce(new Error("not found"));
    await Promise.all([dispatcher.dispatch(query(1)), dispatcher.dispatch(query(2))]);
    await dispatcher.dispatch(query(3));
    assert.deepEqual(seen, [[2, 3], [1, 2, 3]]);
    assert.equal(client.getInputEntity.mock.calls.length, 2);
});

const missed = (chat: number, id: number) => Object.assign(update(chat, id), { missed: true, _entities: new Map() });

function listening() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
    const got: Record<string, number[]> = { event: [], chain: [], independent: [], gap: [] };
    return { client, got };
}

test("missed updates wait for the handlers that are added after the start", async () => {
    const { client, got } = listening();
    for (const id of [2, 3]) await client._updateDispatcher.dispatch(missed(7, id));
    await client._updateDispatcher.dispatch(new UpdateGap({ channelId: bigInt(7), previousPts: 1, pts: 4, recovered: 2, complete: false }));
    client.addEventHandler((event: NewMessageEvent) => got.event.push(event.message.id), new NewMessage({}));
    client.updates.on("newChannelMessage", ({ message, missed }) => missed && got.independent.push(message.id), { independent: true });
    client.updates.on("newChannelMessage", ({ message }) => void got.chain.push(message.id));
    client.updates.on("gap", ({ pts }) => void got.gap.push(pts));
    await tick();
    assert.deepEqual(got, { event: [2, 3], chain: [2, 3], independent: [2, 3], gap: [4] });
    client.addEventHandler(() => got.event.push(0), new NewMessage({}));
    await client._updateDispatcher.dispatch(missed(7, 4));
    assert.deepEqual([got.event, got.chain], [[2, 3, 4, 0], [2, 3, 4]]);
});

test("a handler added long after the start gets no old updates", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client, got } = listening();
    await client._updateDispatcher.dispatch(missed(7, 2));
    await vi.advanceTimersByTimeAsync(10_000);
    client.updates.on("newChannelMessage", ({ message }) => void got.chain.push(message.id));
    await vi.advanceTimersByTimeAsync(1);
    await client._updateDispatcher.dispatch(missed(7, 3));
    assert.deepEqual(got.chain, [3]);
    assert.equal(vi.getTimerCount(), 0);
});

test("a live update that follows missed ones waits with them, a connection state does not", async () => {
    const { client, got } = listening();
    const states: number[] = [];
    vi.spyOn(client._updateDispatcher as any, "deliver").mockImplementationOnce(async (update: any) => void states.push(update.state));
    await client._updateDispatcher.dispatch(missed(7, 2));
    await client._updateDispatcher.dispatch(new UpdateConnectionState(UpdateConnectionState.connected));
    await client._updateDispatcher.dispatch(Object.assign(update(7, 3), { _entities: new Map() }));
    client.updates.on("newChannelMessage", ({ message }) => void got.chain.push(message.id));
    await tick();
    assert.deepEqual([got.chain, states], [[2, 3], [UpdateConnectionState.connected]]);
});

test("live updates do not wait for a handler", async () => {
    const { client, got } = listening();
    await client._updateDispatcher.dispatch(Object.assign(update(7, 2), { _entities: new Map() }));
    client.updates.on("newChannelMessage", ({ message }) => void got.chain.push(message.id));
    await tick();
    assert.deepEqual(got.chain, []);
});
