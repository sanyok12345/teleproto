import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const id = (value: number) => bigInt(value);

test.each<[Api.TypeMessageAction, string[]]>([
    [new Api.MessageActionChatCreate({ title: "", users: [id(7), id(8)] }), ["user 7", "user 8"]],
    [new Api.MessageActionChatAddUser({ users: [id(7)] }), ["user 7"]],
    [new Api.MessageActionChatDeleteUser({ userId: id(8) }), ["user 8"]],
    [new Api.MessageActionChatJoinedByLink({ inviterId: id(7) }), ["user 7"]],
    [new Api.MessageActionChatMigrateTo({ channelId: id(4) }), ["channel 4"]],
    [new Api.MessageActionChannelMigrateFrom({ title: "", chatId: id(3) }), ["chat 3"]],
])("%o names those it is about", (action, expected) => {
    const known = new Map<string, any>([["7", "user 7"], ["8", "user 8"], ["-3", "chat 3"], ["-1000000000004", "channel 4"], ["-1000000000007", "channel 7"]]);
    const message = new Api.MessageService({ id: 1, peerId: new Api.PeerChat({ chatId: id(3) }), date: 1, action });
    message._finishInit(new TelegramClient(new MemorySession(), 1, "hash", {}), known);
    expect(message.actionEntities).toEqual(expected);
});
