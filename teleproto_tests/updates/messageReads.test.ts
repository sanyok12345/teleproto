import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { MessageRead } from "../../teleproto/events";

const id = (value: number) => bigInt(value);
const peer = new Api.PeerUser({ userId: id(7) });
const steps = { pts: 1, ptsCount: 1 };

test.each<[string, Api.TypeUpdate, unknown[]]>([
    ["read by you", new Api.UpdateReadHistoryInbox({ peer, maxId: 9, stillUnreadCount: 0, ...steps }), [7, "inbox", 9, []]],
    ["read by others", new Api.UpdateReadHistoryOutbox({ peer, maxId: 9, ...steps }), [7, "outbox", 9, []]],
    ["read by you in a channel", new Api.UpdateReadChannelInbox({ channelId: id(4), maxId: 9, stillUnreadCount: 0, pts: 1 }), [-1000000000004, "inbox", 9, []]],
    ["read by others in a channel", new Api.UpdateReadChannelOutbox({ channelId: id(4), maxId: 9 }), [-1000000000004, "outbox", 9, []]],
    ["contents", new Api.UpdateReadMessagesContents({ messages: [3, 8, 5], ...steps }), [undefined, "contents", 8, [3, 8, 5]]],
    ["contents in a channel", new Api.UpdateChannelReadMessagesContents({ channelId: id(4), messages: [] }), [-1000000000004, "contents", 0, []]],
])("messages %s", (_, update, expected) => {
    const event = new MessageRead({}).build(update)!;
    const kind = event.contents ? "contents" : event.outbox ? "outbox" : "inbox";
    expect([event.chatId && Number(event.chatId), kind, event.maxId, event.messageIds]).toEqual(expected);
    expect([true, false, undefined].map((inbox) => !!new MessageRead({ inbox }).filter(event))).toEqual([!event.outbox, event.outbox, true]);
});
