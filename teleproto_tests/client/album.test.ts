import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CustomFile } from "../../teleproto/client/methods/uploads";
import { RPCMessageToError } from "../../teleproto/errors";
import type { MTProtoSender, RequestState } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const reference = { id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, dcId: 2 };
const document = new Api.Document({ ...reference, mimeType: "a/b", size: bigInt(1), attributes: [] });
const refusal = new Api.RpcError({ errorCode: 400, errorMessage: "MEDIA_INVALID" });
const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
const file = (name: string) => new CustomFile(name, 1000, "", Buffer.alloc(1000));

function sentAlbum({ multiMedia }: Api.messages.SendMultiMedia): Api.Updates {
    const updates = multiMedia.flatMap(({ randomId }, index) => {
        const message = new Api.Message({ id: index + 1, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "", out: true });
        return [new Api.UpdateMessageID({ id: index + 1, randomId: randomId! }), new Api.UpdateNewMessage({ message, pts: 0, ptsCount: 0 })];
    });
    return new Api.Updates({ updates, users: [], chats: [], date: 1, seq: 0 });
}

function sending(failing?: string) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._selfInputPeer = chat;
    const seen: any[] = [];
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        seen.push(build());
        return true as never;
    });
    vi.spyOn(client, "invoke").mockImplementation(async (request: any) => {
        seen.push(request);
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (request.media?.file?.name === failing && failing) throw RPCMessageToError(refusal, request);
        return (request instanceof Api.messages.UploadMedia ? new Api.MessageMediaDocument({ document }) : sentAlbum(request)) as never;
    });
    const names = () => seen.map(({ className }) => className).filter((name) => name !== "help.GetAppConfig");
    const media = () => seen.filter((request) => request instanceof Api.messages.UploadMedia).map(({ media }) => media);
    return { client, seen, names, media };
}

test("documents given by address are registered before the album is sent", async () => {
    const { client, media, seen } = sending();
    const album = client.sendFile(chat, { file: ["https://a.b/1.mp4", "https://a.b/2.mp4"] });
    await vi.advanceTimersByTimeAsync(1000);
    await album;
    expect(media().map(({ className }) => className)).toEqual(["InputMediaDocumentExternal", "InputMediaDocumentExternal"]);
    expect(seen.at(-1).multiMedia.map(({ media }: any) => media.className)).toEqual(["InputMediaDocument", "InputMediaDocument"]);
});

test("a silent video of an album stays a video unless it is asked for", async () => {
    const flags = async (params: object) => {
        const { client, media } = sending();
        const album = client.sendFile(chat, { file: [file("1.mp4"), file("2.mp4")], ...params });
        await vi.advanceTimersByTimeAsync(1000);
        await album;
        return media().map((item) => (item as Api.InputMediaUploadedDocument).nosoundVideo);
    };
    expect([await flags({}), await flags({ nosoundVideo: false })]).toEqual([[true, true], [false, false]]);
});

test("an album ends with the first file that is refused", async () => {
    const { client, names } = sending("2.bin");
    const album = expect(client.sendFile(chat, { file: ["1", "2", "3", "4", "5"].map((name) => file(`${name}.bin`)) })).rejects.toMatchObject({ errorMessage: "MEDIA_INVALID" });
    await vi.advanceTimersByTimeAsync(5000);
    await album;
    expect(names().filter((name) => name === "upload.SaveFilePart")).toHaveLength(2);
    expect(names()).not.toContain("messages.SendMultiMedia");
});

test("a timeout of Telegram does not end an album", async () => {
    const { client } = sending();
    vi.mocked(client.invoke).mockRestore();
    const timeout = new Api.RpcError({ errorCode: -503, errorMessage: "Timeout" });
    const asked: string[] = [];
    const addStateToQueue = ({ request, resolve, reject }: RequestState) => {
        const { className } = request as Api.AnyRequest;
        asked.push(className);
        if (className !== "messages.UploadMedia") return resolve(sentAlbum(request as Api.messages.SendMultiMedia));
        if (asked.length === 2) reject(RPCMessageToError(timeout, request as Api.AnyRequest));
        else resolve(new Api.MessageMediaDocument({ document }));
    };
    client._sender = { addStateToQueue, cancelRequest() {} } as unknown as MTProtoSender;
    client._connectedDeferred.resolve();
    const album = client.sendFile(chat, { file: [file("1.bin"), file("2.bin")] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await album).toHaveLength(2);
    expect(asked).toEqual([...Array(3).fill("messages.UploadMedia"), "messages.SendMultiMedia"]);
});

test("a thumbnail may be given as a file of one's own", async () => {
    const { client, seen } = sending();
    const sent = client.sendFile(chat, { file: [file("1.bin"), file("2.bin")], thumb: file("thumb.jpg"), forceDocument: true });
    await vi.advanceTimersByTimeAsync(3000);
    await sent;
    const media = seen.filter((request) => request instanceof Api.messages.UploadMedia).map(({ media }) => (media as any).thumb?.name);
    expect(media).toEqual(["thumb.jpg", "thumb.jpg"]);
});

test("lost parts of an uploaded file are saved again, however many", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const parts: number[] = [];
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        parts.push((build() as unknown as Api.upload.SaveFilePart).filePart);
        return true as never;
    });
    const uploaded = await client.uploadFile({ file: new CustomFile("a.bin", 8 * 65_536, "", Buffer.alloc(8 * 65_536)) });
    parts.length = 0;
    const lost = ["FILE_PART_3_MISSING", "FILE_PART_5_MISSING", "FILE_PART_0_MISSING"];
    client._connectedDeferred.resolve();
    client._sender = {
        addStateToQueue: (state: any) => {
            const errorMessage = lost.shift();
            if (errorMessage) state.reject(RPCMessageToError(new Api.RpcError({ errorCode: 400, errorMessage }), state.request));
            else state.resolve("sent");
        },
        cancelRequest() {},
    } as never;
    const media = new Api.InputMediaUploadedPhoto({ file: uploaded });
    expect(await client.invoke(new Api.messages.UploadMedia({ peer: chat, media }))).toBe("sent");
    expect(parts).toEqual([3, 5, 0, 1, 2, 3, 4, 5, 6, 7]);
});

test("a file above the usual limit is refused only when the account is known not to be Premium", async () => {
    const large = new CustomFile("large.bin", 3_000_000_000, "", Buffer.alloc(0));
    const upload = async (premium: boolean) => {
        const client = new TelegramClient(new MemorySession(), 1, "hash", {});
        client._appConfig = {};
        const me = vi.spyOn(client, "getMe").mockImplementation(async () => void (client._premium = premium) as never);
        vi.spyOn(client._files, "run").mockRejectedValue(new Error("started"));
        const error = await client.uploadFile({ file: large }).then(() => "", ({ message }) => message);
        return [error.includes("larger than"), me.mock.calls.length];
    };
    expect([await upload(true), await upload(false)]).toEqual([[false, 1], [true, 1]]);
});
