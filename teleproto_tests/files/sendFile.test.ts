import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import type { SendFileInterface } from "../../teleproto/client/methods/uploads";
import { MemorySession } from "../../teleproto/sessions";

const reference = { id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, dcId: 2 };
const photo = new Api.Photo({ ...reference, sizes: [] });
const document = new Api.Document({ ...reference, mimeType: "a/b", size: bigInt(1), attributes: [] });
const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
const channel = new Api.InputPeerChannel({ channelId: bigInt(5), accessHash: bigInt(1) });
const named = (name: string) => Object.assign(Buffer.from("content"), { name });

function sending() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    vi.spyOn(client._files, "run").mockResolvedValue(true as never);
    const requests: any[] = [];
    vi.spyOn(client, "invoke").mockImplementation(async (request) => {
        requests.push(request);
        return (request instanceof Api.messages.UploadMedia ? new Api.MessageMediaDocument({ document }) : new Api.UpdatesTooLong()) as never;
    });
    const send = async (params: SendFileInterface) => {
        await client.sendFile(chat, params);
        return requests.at(-1);
    };
    return { client, requests, send };
}

test("each kind of file becomes the media it stands for", async () => {
    const { send } = sending();
    const dice = new Api.InputMediaDice({ emoticon: "🎯" });
    const kinds: [SendFileInterface["file"], Partial<SendFileInterface>, string][] = [
        [named("a.jpg"), {}, "InputMediaUploadedPhoto"],
        [named("a.jpg"), { forceDocument: true }, "InputMediaUploadedDocument"],
        [named("a.mp4"), {}, "InputMediaUploadedDocument"],
        [new File(["content"], "a.png"), {}, "InputMediaUploadedPhoto"],
        [new Api.InputFile({ id: bigInt(1), parts: 1, name: "a.jpg", md5Checksum: "" }), {}, "InputMediaUploadedPhoto"],
        ["https://a.b/c.jpg", {}, "InputMediaPhotoExternal"],
        ["https://a.b/c.mp4", {}, "InputMediaDocumentExternal"],
        [photo, {}, "InputMediaPhoto"],
        [new Api.MessageMediaDocument({ document }), {}, "InputMediaDocument"],
        [dice, {}, "InputMediaDice"],
    ];
    for (const [file, options, className] of kinds) expect((await send({ file, ...options })).media.className).toBe(className);
});

test("what cannot be sent is refused before the message", async () => {
    const { client, requests } = sending();
    const files: [unknown, string][] = [
        [undefined, "You need to specify a file"],
        [{ read() {} }, "Could not create file from {}"],
        [__dirname, "Not a valid path nor a url"],
        [{ a: 1 }, "Cannot use [object Object] as file."],
    ];
    for (const [file, message] of files) await expect(client.sendFile(chat, { file } as SendFileInterface)).rejects.toThrow(message);
    await expect(client.sendFile(chat, { file: named("a.txt"), thumb: {} as never })).rejects.toThrow("Could not create file from");
    await expect(client.sendFile(chat, { file: [{ a: 1 } as never, photo] })).rejects.toThrow("Cannot use [object Object] as file.");
    expect(requests).toEqual([]);
});

test("a thumbnail may be uploaded before", async () => {
    const thumb = new Api.InputFile({ id: bigInt(1), parts: 1, name: "thumb.jpg", md5Checksum: "" });
    expect((await sending().send({ file: named("a.txt"), thumb })).media.thumb).toBe(thumb);
});

test("the options of a file and of an album reach the request", async () => {
    const options = {
        silent: true,
        scheduleDate: 1_800_000_000,
        clearDraft: true,
        noforwards: true,
        background: true,
        updateStickersetsOrder: true,
        allowPaidFloodskip: true,
        allowPaidStars: bigInt(5),
        effect: bigInt(6),
        invertMedia: true,
        sendAs: channel,
    };
    const reply = { replyTo: 3, topMsgId: 2, quoteText: "quote", quoteOffset: 1, replyToPeerId: channel, quickReplyShortcut: "later" };
    const { send } = sending();
    const single = await send({ file: photo, caption: "**caption**", scheduleRepeatPeriod: 60, ...options, ...reply });
    const album = await send({ file: [photo, document], caption: ["one", "two"], ...options, ...reply });
    for (const request of [single, album]) {
        expect(request).toMatchObject({ peer: chat, ...options, quickReplyShortcut: { shortcut: "later" } });
        expect(request.replyTo).toMatchObject({ replyToMsgId: 3, topMsgId: 2, quoteText: "quote", quoteOffset: 1, replyToPeerId: channel });
    }
    expect(single).toMatchObject({ message: "caption", entities: [{ className: "MessageEntityBold" }], scheduleRepeatPeriod: 60 });
    expect(album.multiMedia.map(({ message }: Api.InputSingleMedia) => message)).toEqual(["one", "two"]);
});

test("an options object may be used again as soon as the call has returned", async () => {
    const { client, requests } = sending();
    const options: SendFileInterface = { file: named("one.jpg"), caption: "one", silent: true, spoiler: true, sendAs: channel };
    const first = client.sendFile(chat, options);
    Object.assign(options, { file: photo, caption: "two", silent: false, spoiler: false, sendAs: undefined });
    await first;
    await client.sendFile(chat, options);
    expect(requests.map(({ message, silent, sendAs }) => [message, silent, sendAs])).toEqual([["one", true, channel], ["two", false, undefined]]);
    expect(requests[0].media).toMatchObject({ file: { name: "one.jpg" }, spoiler: true });
});

test("options may be getters of a class", async () => {
    class Post {
        get file() { return photo; }
        get caption() { return "text"; }
        get silent() { return true; }
    }
    expect(await sending().send(new Post())).toMatchObject({ message: "text", silent: true, media: { className: "InputMediaPhoto" } });
});
