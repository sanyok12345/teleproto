import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "output-file-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

const KB = 1024;
const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), thumbSize: "" });

function serving(size = 300 * KB, onPart?: () => void) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const settings = vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    const content = Buffer.from(Array.from({ length: size }, (_, index) => index % 251));
    const run = vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        onPart?.();
        const { offset, limit } = build() as unknown as Api.upload.GetFile;
        const from = offset.toJSNumber();
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: content.subarray(from, from + limit) }) as never;
    });
    const download = (options: object = {}) => client.downloadFile(location, { dcId: 2, fileSize: bigInt(size), ...options });
    return { client, content, download, run, settings };
}

test("a stream gets the whole file, also when the application ends it itself", async () => {
    const { content, download } = serving();
    for (const isEnded of [false, true]) {
        const path = join(home, `${isEnded}.bin`);
        const outputFile = createWriteStream(path);
        const progressCallback = async (loaded: bigInt.BigInteger, total: bigInt.BigInteger) => {
            if (isEnded && loaded.equals(total)) await new Promise<void>((done) => void outputFile.end(done));
        };
        expect(await download({ outputFile, progressCallback })).toBe(resolve(path));
        expect(readFileSync(path).equals(content)).toBe(true);
    }
});

test("a stream that cannot be opened fails the download, not the process", async () => {
    const { client, download, settings } = serving();
    let answer!: (settings: { [key: string]: unknown }) => void;
    settings.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const outputFile = createWriteStream(join(home, "missing", "file.bin"));
    const downloaded = expect(download({ outputFile })).rejects.toThrow("ENOENT");
    await new Promise<void>((resolve) => outputFile.once("close", resolve));
    answer({});
    await downloaded;
    expect(client._files.manager("download", 2).size).toBe(0);
});

test("a stream destroyed by the application ends the download", async () => {
    const outputFile = createWriteStream(join(home, "file.bin"));
    const { download } = serving(3000 * KB, () => outputFile.destroy());
    for (let i = 0; i < 6; i++) await expect(download({ outputFile })).rejects.toThrow("The output stream was destroyed");
});

test("a stream is closed when its download never begins", async () => {
    const { client, download } = serving();
    const releases = await Promise.all(Array.from({ length: 5 }, () => client._files.acquireDownload(2, 1)));
    const controller = new AbortController();
    const streams = ["early", "queued"].map((name) => createWriteStream(join(home, name)));
    const early = expect(download({ outputFile: streams[0], signal: AbortSignal.abort() })).rejects.toThrow("Media operation aborted");
    const queued = expect(download({ outputFile: streams[1], signal: controller.signal })).rejects.toThrow("Media operation aborted");
    await early;
    controller.abort();
    await queued;
    expect(streams.map(({ destroyed }) => destroyed)).toEqual([true, true]);
    for (const release of releases) release();
});

test("a wrong part size takes no place and creates no file", async () => {
    const { client, download } = serving();
    for (let i = 0; i < 6; i++) {
        await expect(download({ partSizeKb: 3, outputFile: join(home, "file.bin") })).rejects.toThrow("partSizeKb must be a multiple of 4");
    }
    expect(existsSync(join(home, "file.bin"))).toBe(false);
    (await client._files.acquireDownload(2, 1))();
});

test("the other parts of a failed download are not repeated", async () => {
    const { download, run } = serving(3000 * KB);
    const signals: AbortSignal[] = [];
    run.mockImplementation((_kind, _dcId, _build, signal) => {
        signals.push(signal!);
        return new Promise((_, reject) => signals.length === 1 && setTimeout(reject, 200, new Error("refused")));
    });
    await expect(download()).rejects.toThrow("refused");
    expect(signals.length).toBeGreaterThan(1);
    expect(signals.every(({ aborted }) => aborted)).toBe(true);
});

test("photos and link previews are read on after their file reference has expired", async () => {
    const reference = { id: bigInt(1), accessHash: bigInt(1), date: 1, dcId: 2 };
    const sizes = [new Api.PhotoSize({ type: "x", w: 1, h: 1, size: 10 })];
    const photo = (state: number) => new Api.Photo({ ...reference, fileReference: Buffer.from([state]), sizes });
    const document = (state: number) => new Api.Document({ ...reference, fileReference: Buffer.from([state]), mimeType: "a/b", size: bigInt(10), attributes: [] });
    const page = (parts: object) => new Api.MessageMediaWebPage({ webpage: new Api.WebPage({ id: bigInt(2), url: "", displayUrl: "", hash: 0, ...parts }) });
    const kinds: ((state: number) => Api.TypeMessageMedia)[] = [
        (state) => new Api.MessageMediaPhoto({ photo: photo(state) }),
        (state) => page({ document: document(state) }),
        (state) => page({ photo: photo(state) }),
    ];
    for (const media of kinds) {
        const client = new TelegramClient(new MemorySession(), 1, "hash", {});
        const message = (state: number) => {
            const made = new Api.Message({ id: 5, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "", media: media(state) });
            made._finishInit(client, new Map(), new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) }));
            return made;
        };
        vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
            const { location } = build() as unknown as { location: Api.InputPhotoFileLocation };
            if (location.fileReference[0] === 1) throw Object.assign(new Error("expired"), { errorMessage: "FILE_REFERENCE_EXPIRED" });
            return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(10) }) as never;
        });
        const read = vi.spyOn(client, "getMessages").mockResolvedValue([message(2)] as never);
        expect(await client.downloadMedia(message(1))).toHaveLength(10);
        expect(read).toHaveBeenCalledTimes(1);
    }
});

test("files from the web come from the data center that Telegram names, or from its usual one", async () => {
    const used = async (options: { testServers?: boolean }, webfileDcId?: number) => {
        const client = new TelegramClient(new MemorySession(), 1, "hash", options);
        if (webfileDcId) client._config = { webfileDcId } as Api.Config;
        const webFile = new Api.upload.WebFile({ size: 1, mimeType: "a/b", fileType: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(1) });
        const run = vi.spyOn(client._files, "run").mockResolvedValue(webFile as never);
        await client.downloadMedia(new Api.WebDocument({ url: "https://a.b/c", accessHash: bigInt(1), size: 1, mimeType: "a/b", attributes: [] }) as never);
        return run.mock.calls[0].slice(0, 2);
    };
    expect([await used({}), await used({ testServers: true }), await used({}, 5)]).toEqual([["downloadSmall", 4], ["downloadSmall", 2], ["downloadSmall", 5]]);
});

test("a file from the web may be cancelled on its way", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._config = { webfileDcId: 2 } as Api.Config;
    let parts = 0;
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        parts++;
        const { limit } = build() as unknown as Api.upload.GetWebFile;
        return new Api.upload.WebFile({ size: 1_000_000, mimeType: "a/b", fileType: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(limit) }) as never;
    });
    const media = new Api.WebDocument({ url: "https://a.b/c", accessHash: bigInt(1), size: 1_000_000, mimeType: "a/b", attributes: [] });
    const progress = Object.assign(async () => void (progress.isCanceled = parts === 2), { isCanceled: false });
    expect(await client.downloadMedia(media as never, { progressCallback: progress as never })).toBeUndefined();
    expect(parts).toBe(2);
});
