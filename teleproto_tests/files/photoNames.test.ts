import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CustomFile } from "../../teleproto/client/methods/uploads";
import { MemorySession } from "../../teleproto/sessions";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "photo-names-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

function uploading() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    vi.spyOn(client._files, "run").mockResolvedValue(true as never);
    return { client };
}

test("photos of a chat or a profile are sent with the extension Telegram asks for", async () => {
    const { client } = uploading();
    const sent = vi.spyOn(client, "invoke").mockResolvedValue(new Api.UpdatesTooLong() as never);
    const channel = new Api.InputPeerChannel({ channelId: bigInt(5), accessHash: bigInt(1) });
    const picture = Buffer.from("ffd8ffe0", "hex");
    const saved = join(home, "upload_8f1c2");
    writeFileSync(saved, picture);
    const nameOf = (call: number) => {
        const { file, photo, video } = sent.mock.calls[call][0] as any;
        return (file ?? photo?.file ?? video).name;
    };
    await client.uploadProfilePhoto({ file: picture });
    await client.uploadProfilePhoto({ file: saved });
    await client.uploadProfilePhoto({ file: new CustomFile("me.PNG", 4, "", picture) });
    await client.editPhoto(channel, picture);
    await client.uploadProfilePhoto({ video: new CustomFile("me.mp4", 4, "", picture) });
    expect([0, 1, 2, 3, 4].map(nameOf)).toEqual(["unnamed.jpg", "upload_8f1c2.jpg", "me.PNG", "unnamed.jpg", "me.mp4"]);
});
