import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { FileDownloader, type PartSink } from "../../teleproto/client/files/download/FileDownloader";
import type { FileTransfers } from "../../teleproto/client/files/FileTransfers";
import { ResourceManager } from "../../teleproto/client/files/balance/ResourceManager";
import { OrderedSink } from "../../teleproto/client/files/download/sinks";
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

type CdnAnswer = (bytes: Buffer, offset: number, signal: AbortSignal) => Promise<Buffer> | Buffer;

function redirected(answer: CdnAnswer, { fileSize = 512 * KB, isAnnounced = true } = {}) {
    const content = randomBytes(fileSize);
    const [encryptionKey, encryptionIv] = [randomBytes(32), Buffer.alloc(16)];
    const fileHashes = Array.from({ length: Math.ceil(fileSize / (128 * KB)) }, (_, id) => {
        const hash = createHash("sha256").update(content.subarray(id * 128 * KB, (id + 1) * 128 * KB)).digest();
        return new Api.FileHash({ offset: bigInt(id * 128 * KB), limit: 128 * KB, hash });
    });
    const redirect = new Api.upload.FileCdnRedirect({ dcId: 203, fileToken: Buffer.from("token"), encryptionKey, encryptionIv, fileHashes });
    const encrypt = (offset: number, bytes: Buffer) => {
        const iv = Buffer.alloc(16);
        iv.writeUInt32BE(offset / 16, 12);
        return createCipheriv("aes-256-ctr", encryptionKey, iv).update(bytes);
    };
    const asked: string[] = [];
    const run = async (kind: string, _dcId: number, build: () => Api.upload.GetFile, signal: AbortSignal) => {
        const { offset, limit, cdnSupported } = build();
        const from = offset.toJSNumber();
        const bytes = content.subarray(from, from + limit);
        if (kind !== "cdn") return cdnSupported ? redirect : new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes });
        asked.push(`${from / KB}+${limit / KB}`);
        return new Api.upload.CdnFile({ bytes: encrypt(from, await answer(bytes, from, signal)) });
    };
    const manager = new ResourceManager(2 * MB, "baseline");
    const pauseCdn = vi.fn();
    const transfers = { manager: () => manager, run, cdnReachable: async () => true, pauseCdn } as unknown as FileTransfers;
    const received = Buffer.alloc(content.length);
    const reasons: string[] = [];
    const write = (offset: number, bytes: Buffer) => {
        if (!bytes.equals(content.subarray(offset, offset + bytes.length))) throw new Error("wrong bytes");
        bytes.copy(received, offset);
    };
    const downloader = new FileDownloader(transfers, {
        ...{ location, dcId: 2, kind: "download", size: isAnnounced ? fileSize : undefined, partSize: 64 * KB, cdn: true, sink: { write } },
        onCdnUnavailable: (_dcId, reason) => void reasons.push(reason),
    });
    const done = downloader.run().then(() => received.equals(content), (error) => error.message);
    return { done, reasons, pauseCdn, asked };
}

const refusal = Object.assign(new Error("FILE_TOKEN_INVALID"), { errorMessage: "FILE_TOKEN_INVALID" });
const silence: CdnAnswer = (_bytes, _offset, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));

test("a content server is asked for whole blocks, and Telegram for the incomplete last one", async () => {
    for (const [fileSize, isAnnounced] of [[384 * KB, true], [300 * KB + 17, true], [320 * KB, true]] as const) {
        const { done, reasons, asked } = redirected((bytes) => bytes, { fileSize, isAnnounced });
        expect([await done, reasons, asked]).toEqual([true, [], ["0+128", "128+128", "256+128"].slice(0, Math.floor(fileSize / (128 * KB)))]);
    }
});

test("only Telegram says where a file of unknown size ends", async () => {
    for (const fileSize of [256 * KB, 300 * KB + 17, 320 * KB]) {
        const { done, reasons } = redirected((bytes) => bytes, { fileSize, isAnnounced: false });
        expect([await done, reasons]).toEqual([true, []]);
    }
    const { done } = redirected((bytes) => bytes.subarray(0, 0), { isAnnounced: false });
    expect(await done).toBe(true);
});

test("a file comes from Telegram itself when its content server refuses a part", async () => {
    const { done, reasons, pauseCdn } = redirected((bytes, offset) => (offset ? Promise.reject(refusal) : bytes));
    expect([await done, reasons, pauseCdn.mock.calls]).toEqual([true, ["FILE_TOKEN_INVALID"], []]);
});

test("a content server cannot spoil a file", async () => {
    const altered: CdnAnswer = (bytes) => Buffer.from(bytes.map((byte, index) => (index === 100_000 ? byte ^ 1 : byte)));
    const { done, reasons } = redirected(altered);
    expect([await done, reasons]).toEqual([true, ["CDN file hash mismatch at offset 0"]]);
    for (const size of [0, 16, 64 * KB, 128 * KB + 16]) {
        const other = redirected((bytes) => Buffer.concat([bytes, bytes]).subarray(0, size));
        expect([await other.done, other.reasons]).toEqual([true, []]);
    }
});

test("a content server that stays silent is left after a while", async () => {
    vi.useFakeTimers();
    const { done, reasons, pauseCdn } = redirected((bytes, offset, signal) => (offset ? silence(bytes, offset, signal) : bytes));
    await vi.advanceTimersByTimeAsync(14_000);
    expect(reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([await done, reasons, pauseCdn.mock.calls, vi.getTimerCount()]).toEqual([true, ["it does not answer"], [[203]], 0]);
    vi.useRealTimers();
});
