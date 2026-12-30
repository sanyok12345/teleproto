import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "symbolic-links-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

function uploading() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    const parts: Buffer[] = [];
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, _dcId, build) => {
        parts.push((build() as unknown as Api.upload.SaveFilePart).bytes);
        return true as never;
    });
    return { client, parts };
}

test("paths that are symbolic links work like the files and directories behind them", async () => {
    const { client, parts } = uploading();
    const sent = vi.spyOn(client, "invoke").mockResolvedValue(new Api.UpdatesTooLong() as never);
    const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
    writeFileSync(join(home, "notes.txt"), "content");
    symlinkSync(join(home, "notes.txt"), join(home, "link.txt"));
    await client.sendFile(chat, { file: join(home, "link.txt") });
    expect(Buffer.concat(parts).toString()).toBe("content");
    expect((sent.mock.calls[0][0] as any).media.file.name).toBe("link.txt");

    mkdirSync(join(home, "real"));
    symlinkSync(join(home, "real"), join(home, "linked"));
    const size = new Api.PhotoCachedSize({ type: "m", w: 1, h: 1, bytes: Buffer.from("picture") });
    const photo = new Api.Photo({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, dcId: 2, sizes: [size] });
    const message = new Api.Message({ id: 1, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 5, message: "", media: new Api.MessageMediaPhoto({ photo }) });
    expect(await client.downloadMedia(message, { outputFile: join(home, "linked") })).toBe(join(home, "linked", "photo5.jpg"));
    expect(readFileSync(join(home, "real", "photo5.jpg"), "utf8")).toBe("picture");
    await expect(client.sendFile(chat, { file: join(home, "linked") })).rejects.toThrow("Not a valid path");
});
