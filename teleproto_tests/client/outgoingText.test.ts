import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const ann = new Api.User({ id: bigInt(7), accessHash: bigInt(70), firstName: "Ann" });
const peer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
const at = (offset: number, length: number) => ({ offset, length });

function sender() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._entityCache.add([ann]);
    const requests: any[] = [];
    client.invoke = (async (request: Api.AnyRequest) => {
        requests.push(request);
        const { randomId } = request as Api.messages.SendMessage;
        const message = new Api.Message({ id: 1, peerId: new Api.PeerUser({ userId: bigInt(1) }), date: 1, message: "", out: true });
        const updates = [new Api.UpdateMessageID({ id: 1, randomId }), new Api.UpdateNewMessage({ message, pts: 1, ptsCount: 1 })];
        return new Api.Updates({ updates, users: [], chats: [], date: 0, seq: 0 });
    }) as unknown as TelegramClient["invoke"];
    const send = async (params: Parameters<TelegramClient["sendMessage"]>[1]) => {
        await client.sendMessage(peer, params);
        const { message, entities } = requests.at(-1);
        return [message, (entities ?? []).map((e: any) => [e.className.replace("MessageEntity", ""), e.offset, e.length])];
    };
    return { client, requests, send };
}

test("text without a parse mode is cleaned and trimmed", async () => {
    const { send } = sender();
    await expect(send({ message: "  **raw**\r\n\u0001x \n", parseMode: false })).resolves.toEqual(["**raw**\n x", []]);
});

test("a text cut inside an emoji is still sent", async () => {
    const { send } = sender();
    await expect(send({ message: "**cut** 🙂".slice(0, -1) })).resolves.toEqual(["cut \ufffd", [["Bold", 0, 3]]]);
    await expect(send({ message: "<b>cut 🙂".slice(0, -1), parseMode: "html" })).resolves.toEqual(["cut \ufffd", [["Bold", 0, 5]]]);
    await expect(send({ message: "cut 🙂".slice(0, -1), formattingEntities: [new Api.MessageEntityBold(at(0, 3))] })).resolves.toEqual([
        "cut \ufffd", [["Bold", 0, 3]],
    ]);
});

test("a number is sent as text", async () => {
    const { send } = sender();
    for (const parseMode of [undefined, "html", false] as const) {
        await expect(send({ message: 5 as unknown as string, parseMode })).resolves.toEqual(["5", []]);
    }
});

test("caller entities follow the trimmed text and are repaired", async () => {
    const { send } = sender();
    const formattingEntities = [
        new Api.MessageEntityItalic(at(9, 6)),
        new Api.MessageEntityBold(at(2, 5)),
        new Api.MessageEntityBold(at(5, 4)),
        new Api.MessageEntityCode(at(3, 0)),
    ];
    await expect(send({ message: "  hello world  ", formattingEntities })).resolves.toEqual([
        "hello world", [["Bold", 0, 7], ["Italic", 7, 4]],
    ]);
    expect(formattingEntities[1].offset).toBe(2);
    await expect(send({ message: "short", formattingEntities: [new Api.MessageEntityBold(at(2, 9))] })).rejects.toThrow("ends after the end of the text");
});

test("entities found by the server are not sent", async () => {
    const { send } = sender();
    const formattingEntities = [
        new Api.MessageEntityMention(at(0, 6)),
        new Api.MessageEntityHashtag(at(7, 4)),
        new Api.MessageEntityUrl(at(12, 5)),
        new Api.MessageEntityBold(at(7, 4)),
    ];
    await expect(send({ message: "@durov #tag t.me/", formattingEntities })).resolves.toEqual(["@durov #tag t.me/", [["Bold", 7, 4]]]);
});

test("at most 100 formatting entities are sent, custom emoji aside", async () => {
    const { send } = sender();
    const message = "🙂 ".repeat(3) + "a ".repeat(130);
    const emoji = [0, 3, 6].map((offset) => new Api.MessageEntityCustomEmoji({ ...at(offset, 2), documentId: bigInt(5) }));
    const code = Array.from({ length: 60 }, (_, i) => new Api.MessageEntityCode(at(9 + i * 2, 1)));
    const bold = Array.from({ length: 60 }, (_, i) => new Api.MessageEntityBold(at(9 + 130 + i * 2, 1)));
    const [, entities] = await send({ message, formattingEntities: [...bold, ...code, ...emoji] });
    const count = (name: string) => entities.filter(([type]: [string]) => type === name).length;
    expect([count("CustomEmoji"), count("Code"), count("Bold")]).toEqual([3, 60, 40]);
});

test("mentions are resolved and keep their input users", async () => {
    const { send, requests } = sender();
    const formattingEntities = [
        new Api.MessageEntityMentionName({ ...at(1, 3), userId: bigInt(7) }),
        new Api.MessageEntityTextUrl({ ...at(5, 3), url: "tg://user?id=7" }),
        new Api.InputMessageEntityMentionName({ ...at(9, 2), userId: new Api.InputUserSelf() }),
        new Api.MessageEntityTextUrl({ ...at(12, 4), url: "example.com" }),
    ];
    const [text] = await send({ message: " Ann ann me link", formattingEntities });
    expect(text).toBe("Ann ann me link");
    const sent = requests.at(-1).entities;
    expect(sent.map((e: any) => [e.className, e.offset, e.length])).toEqual([
        ["InputMessageEntityMentionName", 0, 3],
        ["InputMessageEntityMentionName", 4, 3],
        ["InputMessageEntityMentionName", 8, 2],
        ["MessageEntityTextUrl", 11, 4],
    ]);
    expect(sent[0].userId.accessHash.toString()).toBe("70");
    expect(sent[2].userId).toBeInstanceOf(Api.InputUserSelf);
    expect(sent[3].url).toBe("http://example.com/");
});

test("copying a message keeps its text literally", async () => {
    const { client, send, requests } = sender();
    const message = new Api.Message({ id: 1, peerId: new Api.PeerUser({ userId: bigInt(1) }), date: 1, message: "2 ** 3 ** 4" });
    await expect(send({ message })).resolves.toEqual(["2 ** 3 ** 4", []]);
    const document = new Api.Document({
        id: bigInt(5), accessHash: bigInt(6), fileReference: Buffer.alloc(1), date: 1, mimeType: "text/plain", size: bigInt(1), dcId: 2, attributes: [],
    });
    await client.sendMessage(peer, { message: new Api.Message({ ...message.originalArgs, media: new Api.MessageMediaDocument({ document }) }) });
    expect(requests.at(-1).message).toBe("2 ** 3 ** 4");
});

test("whitespace alone is not a message, and drafts keep their spaces", async () => {
    const { client, send, requests } = sender();
    await expect(send({ message: " \n ", parseMode: false })).rejects.toThrow("cannot be empty");
    await client.saveDraft(peer, { message: "draft  ", formattingEntities: [new Api.MessageEntityBold(at(0, 5))] });
    expect(requests.at(-1).message).toBe("draft  ");
});

test("HTML messages may use any named character", async () => {
    const { send } = sender();
    await expect(send({ message: "<b>&lt;&gt;&amp;&quot;</b> &#8212; &mdash; a&nbsp;b", parseMode: "html" })).resolves.toEqual([
        '<>&" — — a\u00a0b', [["Bold", 0, 4]],
    ]);
});

test("a link to a user becomes a mention, one to nobody loses its link", async () => {
    const { send } = sender();
    await expect(send({ message: "[Ann](tg://user?id=7), [no one](tg://user?id=8), [site](example.com)" })).resolves.toEqual([
        "Ann, no one, site", [["InputMentionName", 0, 3], ["TextUrl", 13, 4]],
    ]);
});
