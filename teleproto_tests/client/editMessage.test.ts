import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, Button } from "../../teleproto";
import { answering, inputUser, message } from "./answering";

const chat = inputUser(9);
const bold = new Api.MessageEntityBold({ offset: 0, length: 2 });
const photo = new Api.Photo({ id: bigInt(5), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, sizes: [], dcId: 1 });

test("a message named by its ID gets exactly what is given", async () => {
    const { client, requests } = answering();
    await client.editMessage(chat, { message: 7, text: "**new** text" });
    await client.editMessage(chat, { message: 7, text: "new", formattingEntities: [bold], linkPreview: false });
    await client.editMessage(chat, { message: 7, file: new Api.MessageMediaPhoto({ photo }) });
    const [parsed, formatted, file] = requests;
    expect([parsed.id, parsed.message, parsed.entities[0].className, parsed.noWebpage]).toEqual([7, "new text", "MessageEntityBold", false]);
    expect([formatted.message, formatted.entities, formatted.noWebpage]).toEqual(["new", [bold], true]);
    expect([file.message, file.media.className]).toEqual(["", "InputMediaPhoto"]);
});

test("a message object is written back with its own content", async () => {
    const { client, requests } = answering();
    const original = message(7, { entities: [bold], replyMarkup: new Api.ReplyKeyboardHide({}), media: new Api.MessageMediaPhoto({ photo }) });
    await client.editMessage(chat, { message: original, text: "ignored" });
    await client.editMessage(chat, { message: original, buttons: Button.forceReply() });
    expect(requests.map(({ id, message, entities }) => [id, message, entities])).toEqual([[7, "m7", [bold]], [7, "m7", [bold]]]);
    expect(requests.map(({ media, replyMarkup }) => [media.className, replyMarkup.className])).toEqual([
        ["InputMediaPhoto", "ReplyKeyboardHide"], ["InputMediaPhoto", "ReplyKeyboardForceReply"],
    ]);
});

test("an edit without a message or without anything new is refused", async () => {
    const { client, requests } = answering();
    await expect(client.editMessage(chat, { message: 7 })).rejects.toThrow("You have to provide either file or text or schedule property.");
    await expect(client.editMessage(chat, { message: "7" as never, text: "new" })).rejects.toThrow("must be either a number or a Api.Message type");
    expect(requests).toEqual([]);
});

test("a message object with a link preview is written back without media", async () => {
    const { client, requests } = answering();
    const media = new Api.MessageMediaWebPage({ webpage: new Api.WebPageEmpty({ id: bigInt(1) }) });
    await client.editMessage(chat, { message: message(7, { media }) });
    expect([requests[0].message, requests[0].media, requests[0].noWebpage]).toEqual(["m7", undefined, false]);
});
