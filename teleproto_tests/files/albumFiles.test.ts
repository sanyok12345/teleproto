import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "album-files-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

const KB = 1024;

test("files of one album get names of their own in a directory", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        const { location, offset, limit } = build() as unknown as Api.upload.GetFile;
        const content = Buffer.alloc(200 * KB, (location as Api.InputPhotoFileLocation).id.toJSNumber());
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
        const from = offset.toJSNumber();
        return new Api.upload.File({ type: new Api.storage.FileJpeg(), mtime: 1, bytes: content.subarray(from, from + limit) }) as never;
    });
    const picture = (id: number) =>
        new Api.Photo({ id: bigInt(id), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, dcId: 2, sizes: [new Api.PhotoSize({ type: "y", w: 1, h: 1, size: 200 * KB })] });
    const message = (id: number, media: Api.TypeMessageMedia) => new Api.Message({ id, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1700000000, message: "", media });
    const album = [1, 2, 3].map((id) => message(id, new Api.MessageMediaPhoto({ photo: picture(id) })));
    const attached = new Api.Document({ id: bigInt(4), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, mimeType: "application/pdf", size: bigInt(200 * KB), dcId: 2, attributes: [] });
    album.push(message(4, new Api.MessageMediaDocument({ document: attached })));
    const names = ["photo1700000000.jpg", "photo1700000000 (1).jpg", "photo1700000000 (2).jpg", "document1700000000.pdf"];
    for (let round = 0; round < 2; round++) {
        const paths = await Promise.all(album.map((item) => client.downloadMedia(item, { outputFile: home })));
        expect(paths).toEqual(names.map((name) => join(home, name)));
        expect(readdirSync(home).sort()).toEqual([...names].sort());
        for (const [index, path] of paths.entries()) {
            const content = readFileSync(path as string);
            expect(content.equals(Buffer.alloc(200 * KB, index + 1))).toBe(true);
        }
    }
});
