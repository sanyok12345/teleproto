import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, Button } from "../../teleproto";
import { answering, inputUser, message } from "./answering";

const chat = inputUser(9);
const photo = new Api.MessageMediaPhoto({
    photo: new Api.Photo({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, sizes: [], dcId: 1 }),
});
const preview = new Api.MessageMediaWebPage({ webpage: new Api.WebPageEmpty({ id: bigInt(1) }) });
const markup = new Api.ReplyKeyboardHide({});

const sentBy = (randomId: any) => new Api.UpdateMessageID({ id: 7, randomId });
const answer = ({ randomId }: any) => new Api.Updates({
    updates: [sentBy(randomId), new Api.UpdateNewMessage({ message: message(7), pts: 1, ptsCount: 1 })], users: [], chats: [], date: 1, seq: 0,
});

test("a message is sent with the options at the moment of the call", async () => {
    const { client, requests } = answering(answer);
    const options = { message: "", silent: true };
    const sending = ["one", "two"].map((text) => client.sendMessage(chat, Object.assign(options, { message: text })));
    options.silent = false;
    await Promise.all(sending);
    expect(requests.map(({ message, silent }) => [message, silent])).toEqual([["one", true], ["two", true]]);
});

test("a copy keeps the sound, the buttons and the preview of the message unless told otherwise", async () => {
    const { client, requests } = answering(answer);
    const original = message(3, { silent: true, media: preview, replyMarkup: markup });
    await client.sendMessage(chat, { message: original });
    await client.sendMessage(chat, { message: original, silent: false, buttons: Button.forceReply() });
    await client.sendMessage(chat, { message: message(4) });
    expect(requests.map(({ silent, noWebpage, replyMarkup }) => [silent, noWebpage, replyMarkup?.className])).toEqual([
        [true, false, "ReplyKeyboardHide"], [false, false, "ReplyKeyboardForceReply"], [undefined, true, undefined],
    ]);
});

test("files go to sendFile under the names it knows", async () => {
    const { client } = answering();
    const sendFile = vi.spyOn(client, "sendFile").mockResolvedValue(message(7));
    await client.sendMessage(chat, { file: photo, message: "text", schedule: 5, supportStreaming: true, replyTo: 3 });
    expect(sendFile.mock.lastCall).toMatchObject([chat, { file: photo, caption: "text", scheduleDate: 5, supportsStreaming: true, replyTo: 3 }]);
    await client.sendMessage(chat, { message: message(3, { media: photo, silent: true }), schedule: 5 });
    expect(sendFile.mock.lastCall).toMatchObject([chat, { file: photo, caption: "m3", scheduleDate: 5, silent: true, formattingEntities: [] }]);
});

test("a comment goes to the first message of the discussion", async () => {
    const group = new Api.Channel({ id: bigInt(6), accessHash: bigInt(1), title: "group", photo: new Api.ChatPhotoEmpty(), date: 1 });
    const inGroup = { peerId: new Api.PeerChannel({ channelId: bigInt(6) }) };
    const { client, requests } = answering((request) =>
        request instanceof Api.messages.GetDiscussionMessage
            ? new Api.messages.DiscussionMessage({ messages: [message(12, inGroup), message(11, inGroup)], unreadCount: 0, chats: [group], users: [] })
            : answer(request)
    );
    await client.sendMessage(chat, { message: "hi", commentTo: 5, replyTo: 3 });
    expect(requests[1].peer.channelId.toString()).toBe("6");
    expect(requests[1].replyTo.replyToMsgId).toBe(11);
});

test("an empty message is refused before anything is sent", async () => {
    const { client, requests } = answering();
    for (const params of [{}, { message: "" }, { message: "", formattingEntities: [] }]) {
        await expect(client.sendMessage(chat, params)).rejects.toThrow("The message cannot be empty unless a file is provided");
    }
    expect(requests).toEqual([]);
});
