import { expect, test } from "vitest";
import { Api } from "../../teleproto";
import { answering, inputChannel, inputUser, message } from "./answering";

const chat = inputUser(9);
const affected = () => new Api.messages.AffectedMessages({ pts: 1, ptsCount: 1 });

test("a chat is read up to the given ID, or else up to the newest of the messages", async () => {
    const { client, requests } = answering(affected);
    await client.markAsRead(chat, [message(3), 9, 5]);
    await client.markAsRead(chat, message(3));
    await client.markAsRead(chat, message(3), { maxId: 8 });
    await client.markAsRead(chat);
    await client.markAsRead(inputChannel(5), 4);
    expect(requests.map(({ className, maxId }) => [className, maxId])).toEqual([
        ["messages.ReadHistory", 9], ["messages.ReadHistory", 3], ["messages.ReadHistory", 8], ["messages.ReadHistory", 0], ["channels.ReadHistory", 4],
    ]);
});

test("clearing the mentions leaves the messages alone unless one is named", async () => {
    const { client, requests, names } = answering(affected);
    expect(await client.markAsRead(chat, undefined, { clearMentions: true, topMsgId: 2 })).toBe(true);
    expect(requests[0].topMsgId).toBe(2);
    await client.markAsRead(chat, 5, { clearMentions: true });
    expect(names()).toEqual(["messages.ReadMentions", "messages.ReadMentions", "messages.ReadHistory"]);
});

test("without a message every pinned one is unpinned", async () => {
    const { client, requests } = answering();
    await client.unpinMessage(chat, undefined, { topMsgId: 4, savedPeerId: inputUser(3) });
    await client.pinMessage(chat, 7, { notify: true, pmOneSide: true });
    expect(await client.unpinMessage(chat, 7)).toBeUndefined();
    expect(requests[0]).toMatchObject({ className: "messages.UnpinAllMessages", topMsgId: 4, savedPeerId: inputUser(3) });
    expect(requests.slice(1).map(({ id, silent, unpin, pmOneside }) => [id, silent, unpin, pmOneside])).toEqual([[7, false, false, true], [7, true, true, false]]);
});
