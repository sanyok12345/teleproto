import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CallbackQuery } from "../../teleproto/events";
import { MemorySession } from "../../teleproto/sessions";

const id = (value: number) => bigInt(value);
const photo = new Api.ChatPhotoEmpty();
const update = new Api.UpdateBotCallbackQuery({ queryId: id(5), userId: id(7), peer: new Api.PeerUser({ userId: id(7) }), msgId: 3, chatInstance: id(6) });

test.each<[string, Api.TypeChat | undefined]>([
    ["an unknown chat", undefined],
    ["a channel", new Api.Channel({ id: id(4), accessHash: id(1), title: "", photo, date: 1 })],
    ["a group", new Api.Chat({ id: id(3), title: "", photo, participantsCount: 1, date: 1, version: 1 })],
])("an unknown sender in %s is neither the chat nor the bot", async (_, chat) => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "getInputEntity").mockRejectedValue(new Error("unknown"));
    const bot = new Api.Message({ id: 3, peerId: update.peer, date: 1, message: "", fromId: new Api.PeerUser({ userId: id(1) }) });
    bot._sender = new Api.User({ id: id(1), bot: true });
    const ask = vi.spyOn(client, "getMessages").mockResolvedValue([bot] as any);
    const user = new Api.User({ id: id(7), min: true });
    const event = Object.assign(new CallbackQuery({}).build(update, undefined)!, { _entities: new Map([["7", user]]) });
    event._setClient(client);
    event._chat = chat;
    expect([await event.getInputSender(), event.sender, ask.mock.calls]).toEqual([undefined, user, []]);
});
