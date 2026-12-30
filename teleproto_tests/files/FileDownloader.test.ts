import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { FileDownloader, type PartSink } from "../../teleproto/client/files/FileDownloader";
import type { FileTransfers } from "../../teleproto/client/files/FileTransfers";
import { ResourceManager } from "../../teleproto/client/files/ResourceManager";
import { OrderedSink } from "../../teleproto/client/files/sinks";
import { MemorySession } from "../../teleproto/sessions";

const MB = 1024 * 1024;
const SIZE = 200 * MB;
const part = Buffer.alloc(MB);
const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), thumbSize: "" });

function download(sink: PartSink) {
    const manager = new ResourceManager(8 * MB, "baseline");
    const asked: number[] = [];
    let release!: () => void;
    const late = new Promise<void>((resolve) => (release = resolve));
    const run = async (_kind: string, _dcId: number, build: () => Api.upload.GetFile) => {
        const offset = build().offset.toJSNumber();
        asked.push(offset);
        if (!offset) await late;
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: part });
    };
    const transfers = { manager: () => manager, run } as unknown as FileTransfers;
    const downloader = new FileDownloader(transfers, { location, dcId: 2, kind: "download", size: SIZE, partSize: MB, sink });
    return { done: downloader.run(), asked, release };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("parts that wait for a late one take limited memory", async () => {
    const offsets: number[] = [];
    const { done, asked, release } = download(new OrderedSink(0, (offset) => void offsets.push(offset)));
    await settle();
    expect([asked.length, offsets.length]).toEqual([64, 0]);
    release();
    await done;
    expect(offsets).toEqual(Array.from({ length: 200 }, (_, index) => index * MB));
});

test("a target that takes parts in any order does not wait", async () => {
    const offsets = new Set<number>();
    const { done, release } = download({ write: (offset) => void offsets.add(offset) });
    await settle();
    expect(offsets.size).toBeGreaterThan(190);
    release();
    await done;
    expect(offsets.size).toBe(200);
});

test("the hashes of a file are asked for at its data center", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const file = new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(1000) });
    Object.assign(client, { _getAppConfig: async () => ({}) });
    vi.spyOn(client._files, "run").mockResolvedValue(file as never);
    const wrong = new Api.FileHash({ offset: bigInt(0), limit: 1000, hash: Buffer.alloc(32) });
    const invoke = vi.spyOn(client, "invoke").mockResolvedValue([wrong] as never);
    await expect(client.downloadFile(location, { dcId: 4, fileSize: bigInt(1000), verifyHashes: true })).rejects.toThrow("hash mismatch");
    expect(invoke.mock.calls.map(([request, dcId]) => [request.className, dcId])).toEqual([["upload.GetFileHashes", 4]]);
});

test("an iterator left after its last part does not hold a place in the queue", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const file = new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: part.subarray(0, 4096) });
    Object.assign(client, { _getAppConfig: async () => ({}) });
    vi.spyOn(client._files, "run").mockResolvedValue(file as never);
    for (let i = 0; i < 20; i++) {
        const { value } = await client.iterDownload(location, { dcId: 2, limit: 4096, requestSize: 4096 }).next();
        expect(value).toHaveLength(4096);
    }
});

const KB = 1024;

function unsized(answer: (offset: number) => Promise<Buffer>, options: object = {}) {
    const manager = new ResourceManager(2 * MB, "baseline");
    const written: number[] = [];
    let flying = 0;
    let most = 0;
    const run = async (_kind: string, _dcId: number, build: () => Api.upload.GetFile) => {
        most = Math.max(most, ++flying);
        const bytes = await answer(build().offset.toJSNumber()).finally(() => flying--);
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes });
    };
    const transfers = { manager: () => manager, run } as unknown as FileTransfers;
    const sink = { write: (offset: number) => void written.push(offset) };
    const downloader = new FileDownloader(transfers, { location, dcId: 2, kind: "download", partSize: 64 * KB, sink, ...options });
    return { done: downloader.run(), written, most: () => most };
}

test("a file of unknown size is asked for two parts at a time", async () => {
    const { done, written, most } = unsized(async (offset) => {
        await undefined;
        return Buffer.alloc(Math.max(0, Math.min(64 * KB, 4 * MB - offset)));
    });
    await done;
    expect([written.length, most()]).toEqual([64, 2]);
});

test("the places of a download stay busy until its end", async () => {
    let answered = 0;
    const flying: number[] = [];
    const size = 40 * 64 * KB;
    const { done } = unsized(
        async (offset) => {
            flying.push(offset);
            await settle();
            answered++;
            return Buffer.alloc(Math.min(64 * KB, size - offset));
        },
        { size }
    );
    await settle();
    await vi.waitFor(() => expect(answered).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(flying).toHaveLength(40);
    await done;
});

test("a file reference may expire once a minute", async () => {
    vi.useFakeTimers();
    const expired = Object.assign(new Error("expired"), { errorMessage: "FILE_REFERENCE_EXPIRED" });
    const refreshes = async (gapMs: number) => {
        const refusals = [1, 2];
        const refreshLocation = vi.fn(async () => new Api.InputDocumentFileLocation({ ...location.originalArgs }));
        const answer = async (offset: number) => {
            const part = offset / (64 * KB);
            await new Promise((resolve) => setTimeout(resolve, part ? gapMs : 1));
            if (refusals[part]-- > 0) throw expired;
            return Buffer.alloc(64 * KB);
        };
        const { done } = unsized(answer, { size: 128 * KB, refreshLocation });
        const ended = done.then(() => "complete", (error) => error.message);
        await vi.advanceTimersByTimeAsync(300_000);
        return [await ended, refreshLocation.mock.calls.length];
    };
    expect([await refreshes(100), await refreshes(70_000)]).toEqual([["expired", 1], ["complete", 2]]);
    vi.useRealTimers();
});
