import { getEventListeners } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CustomFile } from "../../teleproto/client/methods/uploads";
import { MediaAbortError } from "../../teleproto/errors";
import { MemorySession } from "../../teleproto/sessions";

const MB = 1024 * 1024;

afterEach(() => void vi.useRealTimers());

function transferring() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    vi.spyOn(client._files, "run").mockImplementation(async (kind, _dcId, build) => {
        if (kind === "upload") return true as never;
        const { limit } = build() as unknown as Api.upload.GetFile;
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(limit) }) as never;
    });
    const getMe = vi.spyOn(client, "getMe").mockImplementation((async () => void (client._premium = false)) as never);
    const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), thumbSize: "" });
    const download = (size: number, signal?: AbortSignal) => client.downloadFile(location, { dcId: 2, fileSize: bigInt(size), signal });
    const upload = (size: number) => client.uploadFile({ file: new CustomFile("a.bin", size, "", Buffer.alloc(size)) });
    return { client, getMe, download, upload };
}

test("the first large file asks whose account it is, small ones do not", async () => {
    for (const way of ["download", "upload"] as const) {
        const transfer = transferring();
        await transfer[way](MB);
        expect(transfer.getMe).not.toHaveBeenCalled();
        await transfer[way](11 * MB);
        await transfer[way](11 * MB);
        expect(transfer.getMe).toHaveBeenCalledTimes(1);
    }
});

test("many large files that start at once ask only once", async () => {
    const { client, getMe, download, upload } = transferring();
    getMe.mockImplementation((async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        client._premium = false;
    }) as never);
    await Promise.all([...Array.from({ length: 5 }, () => download(11 * MB)), upload(11 * MB)]);
    expect(getMe).toHaveBeenCalledTimes(1);
});

test("a file is transferred even if nobody can say whose account it is", async () => {
    const refusals = [
        () => Promise.reject(new Error("AUTH_KEY_UNREGISTERED")),
        () => {
            throw new Error("getMe of a program");
        },
    ];
    for (const refuse of refusals) {
        const { getMe, download } = transferring();
        getMe.mockImplementation(refuse);
        expect([(await download(11 * MB))?.length, (await download(11 * MB))?.length, getMe.mock.calls.length]).toEqual([11 * MB, 11 * MB, 1]);
    }
});

test("large files do not wait long for an answer that does not come", async () => {
    vi.useFakeTimers();
    const { getMe, download, upload } = transferring();
    getMe.mockReturnValue(new Promise(() => {}) as never);
    let done = 0;
    for (const start of [download, upload]) void start(11 * MB).then(() => done++);
    await vi.advanceTimersByTimeAsync(1900);
    expect(done).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(2);
    void download(11 * MB).then(() => done++);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, getMe.mock.calls.length, vi.getTimerCount()]).toEqual([3, 1, 0]);
});

test("a download cancelled before the account is known ends at once", async () => {
    const { client, getMe, download } = transferring();
    getMe.mockReturnValue(new Promise(() => {}) as never);
    const controller = new AbortController();
    const cancelled = expect(download(11 * MB, controller.signal)).rejects.toThrow(MediaAbortError);
    const chunks = client.iterDownload(new Api.Document({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, mimeType: "", size: bigInt(11 * MB), dcId: 2, attributes: [] }), { signal: controller.signal });
    const stopped = expect(chunks.next()).rejects.toThrow(MediaAbortError);
    controller.abort();
    await Promise.all([cancelled, stopped]);
    expect(getEventListeners(controller.signal, "abort").length).toBe(0);
});
