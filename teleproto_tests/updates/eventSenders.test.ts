import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CallbackQuery, InlineQuery, UserUpdate } from "../../teleproto/events";
import { MemorySession } from "../../teleproto/sessions";

const id = (value: number) => bigInt(value);
const user = new Api.User({ id: id(7), accessHash: id(1) });
const channel = new Api.Channel({ id: id(4), accessHash: id(1), title: "", photo: new Api.ChatPhotoEmpty(), date: 1 });
const peer = new Api.PeerUser({ userId: id(7) });
const action = new Api.SendMessageTypingAction();

test.each<[string, any, unknown]>([
    ["an inline query", new InlineQuery({}).build(new Api.UpdateBotInlineQuery({ queryId: id(5), userId: id(7), query: "", offset: "" })), user],
    ["a status", new UserUpdate({}).build(new Api.UpdateUserStatus({ userId: id(7), status: new Api.UserStatusEmpty() })), user],
    ["a typing user", new UserUpdate({}).build(new Api.UpdateChatUserTyping({ chatId: id(3), fromId: peer, action })), user],
    ["a typing channel", new UserUpdate({}).build(new Api.UpdateChannelUserTyping({ channelId: id(4), fromId: new Api.PeerChannel({ channelId: id(4) }), action })), channel],
    ["a callback query", new CallbackQuery({}).build(new Api.UpdateBotCallbackQuery({ queryId: id(5), userId: id(7), peer, msgId: 3, chatInstance: id(6) }), undefined), user],
])("the sender of %s is known", async (_, event, sender) => {
    event._entities = new Map<string, unknown>([["7", user], ["-1000000000004", channel]]);
    event._setClient(new TelegramClient(new MemorySession(), 1, "hash", {}));
    expect([event.sender, await event.getSender()]).toEqual([sender, sender]);
    expect(event.inputSender).toBeDefined();
});
