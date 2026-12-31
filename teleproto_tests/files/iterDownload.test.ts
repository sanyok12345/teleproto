import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { RPCMessageToError } from "../../teleproto/errors";

afterEach(() => void vi.useRealTimers());

const KB = 1024;
const PATTERN = Buffer.from(Array.from({ length: 251 }, (_, index) => index));
const document = (size: number, fileReference = Buffer.alloc(1)) =>
    new Api.Document({ id: bigInt(1), accessHash: bigInt(1), fileReference, date: 1, mimeType: "a/b", size: bigInt(size), dcId: 2, attributes: [] });

function serving(size: number, delay: (offset: number) => number = () => 0) {
    vi.useFakeTimers();
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    Object.assign(client, { _getAppConfig: async () => ({}) });
    const content = Buffer.alloc(size, PATTERN);
    const asked: number[] = [];
    const askedAt: number[] = [];
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        const { offset, limit } = build() as unknown as Api.upload.GetFile;
        const from = offset.toJSNumber();
        asked.push(from);
        askedAt.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, delay(from)));
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: content.subarray(from, from + limit) }) as never;
    });
    const file = new Api.MessageMediaDocument({ document: document(size) });
    return { client, content, file, asked, askedAt };
}

const read = async (chunks: AsyncIterable<Buffer>) => {
    const list: Buffer[] = [];
    for await (const chunk of chunks) list.push(chunk);
    return Buffer.concat(list);
};

async function settled<T>(promise: Promise<T>, ms = 0): Promise<T | "waiting"> {
    let result: T | "waiting" = "waiting";
    void promise.then((value) => (result = value));
    await vi.advanceTimersByTimeAsync(ms);
    return result;
}

test("a reader that stops reading gives its place to others once it is far enough ahead", async () => {
    const { client, file, content, asked } = serving(6000 * KB, () => 120);
    const options = { requestSize: 64 * KB };
    const readers = Array.from({ length: 5 }, () => client.iterDownload(file, options));
    await settled(Promise.all(readers.map(async (reader) => [await reader.next(), await reader.next()])), 200);
    const next = client.iterDownload(file, options).next();
    expect(await settled(next, 100)).toBe("waiting");
    expect(await settled(next, 3000)).not.toBe("waiting");
    expect(asked.length).toBeLessThan((5 * 4096) / 64 + 80);
    await vi.advanceTimersByTimeAsync(1000);
    expect(client._files.manager("download", 2).size).toBe(0);
    const rest = settled(read(readers[0]), 2000);
    expect(((await rest) as Buffer).equals(content.subarray(128 * KB))).toBe(true);
});

test("a reader that leaves at any moment gives its place back", async () => {
    const { client, file } = serving(300 * KB, (offset) => (offset * 7) % 13);
    for (let i = 0; i < 40; i++) {
        const reader = client.iterDownload(file, { requestSize: 64 * KB });
        expect(await settled(reader.next(), 20)).not.toBe("waiting");
        void reader.return();
        await vi.advanceTimersByTimeAsync(i % 5);
    }
    await vi.advanceTimersByTimeAsync(100);
    const readers = Array.from({ length: 5 }, () => client.iterDownload(file, { requestSize: 64 * KB }).next());
    expect(await settled(Promise.all(readers), 20)).toHaveLength(5);
});

test("a range that ends behind the file is read whatever the order of the answers", async () => {
    const size = 256 * KB + 4321;
    const { client, content } = serving(size, (offset) => (offset >= size ? 16 - offset / (64 * KB) : 50));
    const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), thumbSize: "" });
    const chunks = read(client.iterDownload(location, { dcId: 2, requestSize: 64 * KB, limit: 1024 * KB }));
    await vi.advanceTimersByTimeAsync(1000);
    expect((await chunks).equals(content)).toBe(true);
});

test("an empty range leaves nothing behind", async () => {
    const { client, file } = serving(600 * KB);
    expect(await read(client.iterDownload(file, { limit: 0 }))).toHaveLength(0);
    expect(client._files.manager("download", 2).size).toBe(0);
});

test("a message is read on after its file reference has expired", async () => {
    const { client, content } = serving(100 * KB);
    const photo = (reference: number) => {
        const media = new Api.MessageMediaDocument({ document: document(100 * KB, Buffer.from([reference])) });
        const message = new Api.Message({ id: 5, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "", media });
        message._finishInit(client, new Map(), new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) }));
        return message;
    };
    const serve = vi.mocked(client._files.run).getMockImplementation()!;
    vi.mocked(client._files.run).mockImplementation(async (kind, dcId, build, signal) => {
        const request = build() as unknown as Api.upload.GetFile;
        const { fileReference } = request.location as Api.InputDocumentFileLocation;
        if (fileReference[0] === 1) throw RPCMessageToError(new Api.RpcError({ errorCode: 400, errorMessage: "FILE_REFERENCE_EXPIRED" }), request);
        return serve(kind, dcId, build, signal);
    });
    vi.spyOn(client, "getMessages").mockResolvedValue([photo(2)] as never);
    const chunks = read(client.iterDownload(photo(1)));
    await vi.advanceTimersByTimeAsync(100);
    expect((await chunks).equals(content)).toBe(true);
});

test("a file is read with a full window from the second chunk on and never behind its end", async () => {
    const { client, file, content, asked } = serving(5000 * KB, () => 50);
    const reader = client.iterDownload(file);
    await settled(reader.next(), 100);
    expect(asked).toHaveLength(2);
    const rest = read(reader);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await rest).equals(content.subarray(512 * KB))).toBe(true);
    expect(Math.max(...asked)).toBeLessThan(content.length);
});

test("the parts of a document above 1 MB are asked for one after another, everything else at once", async () => {
    const { client, askedAt } = serving(1200 * KB, () => 500);
    const moments = async (size: number, location: Api.TypeInputFileLocation) => {
        const downloading = client.downloadFile(location, { dcId: 2, fileSize: bigInt(size), partSizeKb: 256 });
        await settled(downloading, 1500);
        const [first, ...others] = askedAt.splice(0);
        return others.map((at) => at - first);
    };
    const { id, accessHash, fileReference } = document(1);
    const whole = new Api.InputDocumentFileLocation({ id, accessHash, fileReference, thumbSize: "" });
    expect(await moments(1200 * KB, whole)).toEqual([50, 90, 122, 147]);
    expect(await moments(1000 * KB, whole)).toEqual([0, 0, 0]);
    expect(await moments(1200 * KB, new Api.InputPhotoFileLocation({ id, accessHash, fileReference, thumbSize: "y" }))).toEqual([0, 0, 0, 0]);
});

test("a file is read to its real end when its announced size is wrong", async () => {
    for (const size of [0, 1000 * KB, 3072 * KB, 5000 * KB]) {
        const { client, content } = serving(size, () => 10);
        const announced = new Api.MessageMediaDocument({ document: document(3072 * KB) });
        const chunks = read(client.iterDownload(announced));
        await vi.advanceTimersByTimeAsync(1000);
        expect((await chunks).equals(content)).toBe(true);
    }
});

test.each([0, 1000])("a chunk size of %s is refused before the first request", async (requestSize) => {
    const { client, file, asked } = serving(KB);
    await expect(client.iterDownload(file, { requestSize }).next()).rejects.toThrow("requestSize must be divisible by 4096");
    expect(asked).toEqual([]);
});
