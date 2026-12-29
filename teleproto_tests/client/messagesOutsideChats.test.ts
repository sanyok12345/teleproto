import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { Raw } from "../../teleproto/events";

const user = new Api.PeerUser({ userId: bigInt(9) });
const me = new Api.PeerUser({ userId: bigInt(1) });
const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
const photo = new Api.Photo({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, sizes: [], dcId: 1 });
const LATER = 2_000_000_000;

const message = (id: number, fields: object = {}) =>
    new Api.Message({ id, peerId: user, date: LATER, message: `m${id}`, out: true, ...fields });
const quickReply = (id: number) => new Api.UpdateQuickReplyMessage({ message: message(id, { peerId: me, quickReplyShortcutId: 4 }) });
const scheduled = (id: number) => new Api.UpdateNewScheduledMessage({ message: message(id) });
const updates = (...list: Api.TypeUpdate[]) => new Api.Updates({ updates: list, users: [], chats: [], date: 1, seq: 0 });

function connected(answer: (request: any) => unknown) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
    const requests: any[] = [];
    vi.spyOn(client, "invoke").mockImplementation((async (request: any) => {
        requests.push(request);
        return answer(request);
    }) as any);
    return { client, requests };
}

const toQueue = (request: any) =>
    request.randomId ? updates(new Api.UpdateMessageID({ id: 7, randomId: request.randomId }), scheduled(7)) : updates(scheduled(7));
const toShortcut = (request: any) => {
    const randomIds = request.multiMedia?.map((media: any) => media.randomId) ?? (request.randomId ? [request.randomId].flat() : []);
    return updates(...randomIds.map((randomId: any, index: number) => new Api.UpdateMessageID({ id: 7 + index, randomId })), quickReply(7), quickReply(8));
};

const inChatOnly: [string, (sent: Api.Message) => Promise<unknown>][] = [
    ["reply", (sent) => sent.reply({ message: "hi" })],
    ["forwardTo", (sent) => sent.forwardTo(chat)],
    ["copy", (sent) => sent.copy(chat)],
    ["pin", (sent) => sent.pin()],
    ["unpin", (sent) => sent.unpin()],
    ["markAsRead", (sent) => sent.markAsRead()],
    ["react", (sent) => sent.react("👍")],
    ["getReactions", (sent) => sent.getReactions()],
    ["click", (sent) => sent.click({ data: Buffer.from("x") })],
];

async function sendLater(client: TelegramClient) {
    return client.sendMessage(chat, { message: "later", schedule: LATER });
}

test("a scheduled message is edited and deleted among scheduled ones", async () => {
    const { client, requests } = connected(toQueue);
    const sent = await sendLater(client);
    expect([sent.id, sent.isScheduled]).toEqual([7, true]);
    const edited = await sent.edit({ text: "new" });
    expect(requests[1]).toMatchObject({ className: "messages.EditMessage", id: 7, scheduleDate: LATER });
    expect(edited?.isScheduled).toBe(true);
    await client.editMessage(chat, { message: sent, schedule: LATER + 60 });
    expect(requests[2]).toMatchObject({ id: 7, scheduleDate: LATER + 60 });
    await client.editMessage(chat, { message: Object.assign(sent, { scheduleRepeatPeriod: 86400 }) });
    expect(requests[3]).toMatchObject({ id: 7, scheduleDate: LATER, scheduleRepeatPeriod: 86400 });
    const options = Object.freeze({ text: "same" });
    await sent.edit(options);
    expect(requests[4]).toMatchObject({ id: 7, scheduleDate: LATER, scheduleRepeatPeriod: 86400 });
    expect(await sent.delete()).toEqual([]);
    expect(requests[5]).toMatchObject({ className: "messages.DeleteScheduledMessages", peer: chat, id: [7] });
});

test("a quick reply is returned, edited and deleted in its shortcut", async () => {
    const { client, requests } = connected(toShortcut);
    const sent = await client.sendMessage("me", { message: "hi", quickReplyShortcut: "hello" });
    expect([sent.id, sent.quickReplyShortcutId, sent.isScheduled]).toEqual([7, 4, false]);
    expect(sent.inputChat).toBeInstanceOf(Api.InputPeerSelf);
    expect((await sent.edit({ text: "new" }))?.id).toBe(7);
    expect(requests[1]).toMatchObject({ className: "messages.EditMessage", id: 7, quickReplyShortcutId: 4 });
    await sent.delete();
    expect(requests[2]).toMatchObject({ className: "messages.DeleteQuickReplyMessages", shortcutId: 4, id: [7] });
    expect((await client.editMessage("me", { message: sent })).id).toBe(7);
    expect(requests[3]).toMatchObject({ className: "messages.EditMessage", id: 7, quickReplyShortcutId: 4 });
    const file = new Api.MessageMediaPhoto({ photo });
    const album = (await client.sendFile("me", { file: [file, file], quickReplyShortcut: 4 })) as unknown as Api.Message[];
    expect(album.map(({ id }) => id)).toEqual([7, 8]);
});

test("a quick reply belongs to the own chat whatever chat the request names", async () => {
    const { client } = connected(toShortcut);
    const sent = await client.sendMessage(chat, { message: "hi", quickReplyShortcut: 4 });
    const edited = await client.editMessage(chat, { message: 7, text: "new", quickReplyShortcutId: 4 });
    for (const { id, inputChat } of [sent, edited]) expect([id, inputChat]).toEqual([7, expect.any(Api.InputPeerSelf)]);
});

test("a quick reply is answered only inside a shortcut", async () => {
    const { client, requests } = connected(toShortcut);
    const sent = await client.sendMessage("me", { message: "hi", quickReplyShortcut: 4 });
    const file = new Api.MessageMediaPhoto({ photo });
    const inShortcut = { quickReplyShortcut: 4, replyTo: sent };
    await client.sendMessage("me", { message: "text", ...inShortcut });
    await client.sendFile("me", { file, ...inShortcut });
    await client.sendFile("me", { file: [file, file], ...inShortcut });
    await client.forwardMessages("me", { messages: 5, fromPeer: chat, ...inShortcut });
    await sent.reply({ message: "text", quickReplyShortcut: 4 });
    expect(requests.slice(1).map(({ replyTo }) => replyTo.replyToMsgId)).toEqual([7, 7, 7, 7, 7]);
    await expect(client.sendMessage("me", { message: "hi", replyTo: sent })).rejects.toThrow("belongs to a quick reply");
});

test("a stored message with media keeps the way it is sent", async () => {
    const { client, requests } = connected(toShortcut);
    const stored = message(3, { media: new Api.MessageMediaPhoto({ photo }) });
    await client.sendMessage("me", { message: stored, quickReplyShortcut: 4, scheduleRepeatPeriod: 86400, allowPaidFloodskip: true });
    expect(requests[0].quickReplyShortcut).toMatchObject({ shortcutId: 4 });
    expect(requests[0]).toMatchObject({ className: "messages.SendMedia", scheduleRepeatPeriod: 86400, allowPaidFloodskip: true });
});

test.each(inChatOnly)("%s never reaches the chat message with the same ID", async (_, act) => {
    const queue = connected(toQueue);
    const later = await sendLater(queue.client);
    await expect(act(later)).rejects.toThrow("Message 7 is scheduled, it is not in the chat yet");
    const shortcut = connected(toShortcut);
    const saved = await shortcut.client.sendMessage("me", { message: "hi", quickReplyShortcut: 4 });
    await expect(act(saved)).rejects.toThrow("Message 7 belongs to a quick reply, it is not in a chat");
    expect([queue.requests.length, shortcut.requests.length]).toEqual([1, 1]);
});

test("buttons of a scheduled message do not press those of a chat message", async () => {
    const type = new Api.InlineButtonTypeCallback({ data: Buffer.from("x") });
    const rows = [new Api.KeyboardInlineButtonRow({ buttons: [new Api.KeyboardInlineButton({ text: "t", type })] })];
    const { client, requests } = connected((request) => {
        const update = new Api.UpdateNewScheduledMessage({ message: message(7, { replyMarkup: new Api.ReplyInlineMarkup({ rows }) }) });
        return updates(new Api.UpdateMessageID({ id: 7, randomId: request.randomId }), update);
    });
    const sent = await sendLater(client);
    await expect(sent.buttons![0][0].click({})).rejects.toThrow("scheduled");
    expect(requests).toHaveLength(1);
});

test("messages are deleted by the numbering each belongs to", async () => {
    const { client, requests } = connected((request) =>
        request instanceof Api.messages.GetScheduledMessages
            ? new Api.messages.Messages({ messages: [message(7)], topics: [], users: [], chats: [] })
            : request.className === "messages.DeleteMessages" && new Api.messages.AffectedMessages({ pts: 1, ptsCount: 1 })
    );
    const [later] = await client.getScheduledMessages(chat, 7);
    expect(later.isScheduled).toBe(true);
    const saved = message(8, { quickReplyShortcutId: 4 });
    const deleted = await client.deleteMessages(chat, [message(5), later, 6, saved], {});
    expect(deleted).toHaveLength(1);
    expect(requests.slice(1).map(({ className, id }) => [className, id])).toEqual([
        ["messages.DeleteScheduledMessages", [7]],
        ["messages.DeleteQuickReplyMessages", [8]],
        ["messages.DeleteMessages", [5, 6]],
    ]);
});

test("a repeating message sent now returns its next copy as a scheduled one", async () => {
    const { client } = connected(() => updates(new Api.UpdateNewMessage({ message: message(50), pts: 1, ptsCount: 1 }), scheduled(8)));
    const sent = await client.sendScheduledMessages(chat, 7);
    expect(sent.map(({ id, isScheduled }) => [id, isScheduled])).toEqual([[50, false], [8, true]]);
});

test("handlers of every kind get scheduled messages marked", async () => {
    const { client } = connected(() => undefined);
    const seen: (number | boolean)[][] = [];
    const note = (update: any) => void (update.message && seen.push([update.message.id, update.message.isScheduled]));
    client.updates.on("newScheduledMessage", note);
    client.addEventHandler(note, new Raw({}));
    await client.updates.dispatch(scheduled(7));
    client.updates.on("newMessage", note);
    await client.updates.dispatch(new Api.UpdateNewMessage({ message: message(8), pts: 1, ptsCount: 1 }));
    expect(seen).toEqual([[7, true], [7, true], [8, false], [8, false]]);
});

test("the answer to a scheduled reply is looked up in the chat, not among scheduled ones", async () => {
    const replyTo = new Api.MessageReplyHeader({ replyToMsgId: 3 });
    const { client, requests } = connected((request) => {
        if (request instanceof Api.messages.GetMessages) return new Api.messages.Messages({ messages: [message(3)], topics: [], users: [], chats: [] });
        const update = new Api.UpdateNewScheduledMessage({ message: message(7, { replyTo }) });
        return updates(new Api.UpdateMessageID({ id: 7, randomId: request.randomId }), update);
    });
    const sent = await sendLater(client);
    expect((await sent.getReplyMessage())?.id).toBe(3);
    expect(requests).toHaveLength(2);
    expect(requests[1].id).toEqual([3]);
});
