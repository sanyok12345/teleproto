import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, promises, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Api, TelegramClient } from "../../teleproto";
import { CustomFile } from "../../teleproto/client/methods/uploads";
import { MemorySession } from "../../teleproto/sessions";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "upload-file-"))));
afterEach(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
});

const MB = 1024 * 1024;

function uploading(answer: () => Promise<unknown> = async () => true) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    const parts: Buffer[] = [];
    const run = vi.spyOn(client._files, "run").mockImplementation((_kind, _dcId, build) => {
        parts.push((build() as unknown as Api.upload.SaveFilePart).bytes);
        return answer() as never;
    });
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    return { client, parts, run, warn };
}

const file = (content = Buffer.alloc(MB, 7)) => new CustomFile("a.bin", content.length, "", content);

test("a progress callback that rejects does not end the process or the upload", async () => {
    const { client, warn } = uploading();
    const onProgress = vi.fn(async () => {
        throw new Error("MESSAGE_NOT_MODIFIED");
    });
    expect(await client.uploadFile({ file: file(), onProgress })).toBeInstanceOf(Api.InputFile);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onProgress).toHaveBeenCalledTimes(17);
    expect(warn).toHaveBeenCalledTimes(17);
});

test("a progress callback that throws at the start leaves no file open", async () => {
    const path = join(home, "large.bin");
    writeFileSync(path, Buffer.alloc(MB));
    const open = vi.spyOn(promises, "open");
    const { client } = uploading();
    const onProgress = () => {
        throw new Error("no progress");
    };
    await expect(client.uploadFile({ file: new CustomFile("large.bin", MB, path), onProgress, maxBufferSize: 1 })).rejects.toThrow("no progress");
    const handle = await open.mock.results[0].value;
    expect(handle.fd).toBe(-1);
});

test("the other parts of a failed upload are not repeated", async () => {
    const { client, run } = uploading();
    const signals: AbortSignal[] = [];
    run.mockImplementation((_kind, _dcId, _build, signal) => {
        signals.push(signal!);
        return signals.length === 1 ? Promise.reject(new Error("refused")) : new Promise(() => {});
    });
    await expect(client.uploadFile({ file: file() })).rejects.toThrow("refused");
    expect(signals.length).toBeGreaterThan(1);
    expect(signals.every(({ aborted }) => aborted)).toBe(true);
});

test("a buffer changed during its upload is sent as it was", async () => {
    const content = Buffer.alloc(MB, 7);
    const { client, parts } = uploading();
    const uploaded = client.uploadFile({ file: file(content), onProgress: () => void content.fill(0) });
    await uploaded;
    expect(Buffer.concat(parts).equals(Buffer.alloc(MB, 7))).toBe(true);
});

test("a kept file handle does not keep the content of the file", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const path = join(home, "photo.bin");
    writeFileSync(path, Buffer.alloc(MB));
    let content!: WeakRef<ArrayBufferLike>;
    const { client, run } = uploading();
    run.mockImplementation(async (_kind, _dcId, build) => {
        content = new WeakRef((build() as unknown as Api.upload.SaveFilePart).bytes.buffer);
        return true as never;
    });
    const handle = await client.uploadFile({ file: new CustomFile("photo.bin", MB, path) });
    run.mockReset();
    for (let i = 0; i < 20 && content.deref(); i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        collect();
    }
    expect([handle.name, content.deref()]).toEqual(["photo.bin", undefined]);
});
