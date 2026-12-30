import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const KB = 1024;
const content = Buffer.from(Array.from({ length: 300 * KB }, (_, index) => index % 251));
const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), thumbSize: "" });
const sha256 = (block: Buffer) => createHash("sha256").update(block).digest();

function serving(hashOf: (block: Buffer, offset: number) => Buffer) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        const { offset, limit } = build() as unknown as Api.upload.GetFile;
        const bytes = content.subarray(offset.toJSNumber(), offset.toJSNumber() + limit);
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes }) as never;
    });
    const invoke = vi.spyOn(client, "invoke").mockImplementation(async (request) => {
        const from = (request as Api.upload.GetFileHashes).offset!.toJSNumber();
        const hash = hashOf(content.subarray(from, from + 128 * KB), from);
        return [new Api.FileHash({ offset: bigInt(from), limit: 128 * KB, hash })] as never;
    });
    const download = () => client.downloadFile(location, { dcId: 2, fileSize: bigInt(content.length), verifyHashes: true });
    return { download, invoke };
}

test("a download is compared with the hashes of Telegram up to its last bytes", async () => {
    const { download, invoke } = serving(sha256);
    expect(content.equals((await download()) as Buffer)).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(3);
    const altered = serving((block, offset) => sha256(offset === 256 * KB ? Buffer.alloc(1) : block));
    await expect(altered.download()).rejects.toThrow("File hash mismatch at offset 262144");
});

test("a file whose hashes Telegram refuses is downloaded unchecked", async () => {
    const { download, invoke } = serving(() => {
        throw new Error("LOCATION_INVALID");
    });
    expect(await download()).toHaveLength(content.length);
    expect(invoke).toHaveBeenCalledTimes(1);
});
