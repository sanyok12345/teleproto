import { test } from "node:test";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { UpdateDispatcher } from "../../teleproto/client/updates/UpdateDispatcher";
import type { TelegramClient } from "../../teleproto/client/TelegramClient";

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
