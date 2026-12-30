import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const user = new Api.PeerUser({ userId: bigInt(9) });
const elsewhere = new Api.PeerChannel({ channelId: bigInt(5) });

test.each<[string, Api.TypeMessageReplyHeader, unknown[]]>([
    ["message of this chat", new Api.MessageReplyHeader({ replyToMsgId: 3 }), ["through the reply", 3]],
    ["message of this chat with its peer", new Api.MessageReplyHeader({ replyToMsgId: 3, replyToPeerId: user }), ["through the reply", 3]],
    ["message of another chat", new Api.MessageReplyHeader({ replyToMsgId: 3, replyToPeerId: elsewhere }), ["through the reply"]],
    ["story", new Api.MessageReplyStoryHeader({ peer: user, storyId: 3 }), ["through the reply"]],
])("the reply to a %s that is gone is not mistaken for another message", async (_, replyTo, expected) => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const asked: unknown[] = [];
    vi.spyOn(client, "getMessages").mockImplementation(async (_entity, { ids }: any) => (asked.push(typeof ids === "object" ? "through the reply" : ids), [undefined] as any));
    const message = new Api.Message({ id: 7, peerId: user, date: 1, message: "", replyTo });
    message._finishInit(client, new Map());
    expect(await message.getReplyMessage()).toBeUndefined();
    expect(asked).toEqual(expected);
});
