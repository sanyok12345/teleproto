import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { _parseMessageLink } from "../../teleproto/client/methods/messages";
import { answering, message, messages } from "./answering";

const post = (username: string, msgId: number, rest: object = {}) => ({ username, msgId, ...rest });

test.each([
    ["https://t.me/durov/123", post("durov", 123)],
    [" t.me/durov/123 ", post("durov", 123)],
    ["https://telegram.me/s/durov/5", post("durov", 5)],
    ["https://t.me/forum/7/8", post("forum", 8, { thread: 7 })],
    ["https://t.me/durov/12?comment=34&thread=5", post("durov", 12, { comment: 34, thread: 5 })],
    ["https://t.me/c/1234567890/7/55", { channelId: "1234567890", msgId: 55, thread: 7 }],
    ["tg://resolve?domain=durov&post=5&comment=9", post("durov", 5, { comment: 9 })],
    ["tg:resolve?domain=durov&post=5", post("durov", 5)],
    ["tg://privatepost?channel=123&post=5&thread=3", { channelId: "123", msgId: 5, thread: 3 }],
])("%s is a message link", (link, expected) => {
    expect(_parseMessageLink(link)).toEqual({ comment: undefined, thread: undefined, ...expected });
});

test.each([
    "", "not a link", "https://", "https://example.com/durov/5", "https://t.me/durov", "https://t.me/durov/x", "https://t.me/+hash/5", "https://t.me/joinchat/5",
    "https://t.me/c/123", "https://t.me/c/abc/5", "tg://resolve?domain=durov", "tg://privatepost?channel=abc&post=5", "tg://join?invite=x&post=4",
])("%s is not a message link", (link) => {
    expect(_parseMessageLink(link)).toBeUndefined();
});

test("a link to a comment is looked up in the discussion group", async () => {
    const peerId = new Api.PeerChannel({ channelId: bigInt(6) });
    const group = new Api.Channel({ id: bigInt(6), accessHash: bigInt(1), title: "group", photo: new Api.ChatPhotoEmpty(), date: 1 });
    const { client, requests } = answering((request) =>
        request instanceof Api.messages.GetDiscussionMessage
            ? new Api.messages.DiscussionMessage({ messages: [message(11, { peerId })], unreadCount: 0, chats: [group], users: [] })
            : messages(message(34, { peerId }))
    );
    client._entityCache.add([new Api.Channel({ id: bigInt(5), accessHash: bigInt(1), title: "posts", photo: new Api.ChatPhotoEmpty(), date: 1 })]);
    expect((await client.getMessageByLink("https://t.me/c/5/12?comment=34"))?.id).toBe(34);
    expect([requests[0].msgId, requests[1].channel.channelId.toString(), requests[1].id]).toEqual([12, "6", [34]]);
    await expect(client.getMessageByLink("t.me/durov")).rejects.toThrow("Cannot parse message link: t.me/durov");
});

test("the thread of a private link is not its channel", () => {
    const links = ["https://t.me/c/1234567890/55", "https://t.me/c/1234567890/55?thread=7", "https://t.me/c/1234567890/7/55"];
    expect(links.map((link) => _parseMessageLink(link)?.thread)).toEqual([undefined, 7, 7]);
});
