import { expect, test, vi } from "vitest";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const MB = 1024 * 1024;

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

test("a large File is read part by part", async () => {
    const { client, parts } = uploading();
    const content = Buffer.from(Array.from({ length: 11 * MB + 5 }, (_, index) => index % 251));
    const picked = new File([content], "video.mp4");
    const whole = vi.spyOn(picked, "arrayBuffer");
    const uploaded = await client.uploadFile({ file: picked, maxBufferSize: MB });
    expect(uploaded).toBeInstanceOf(Api.InputFileBig);
    expect(whole).not.toHaveBeenCalled();
    expect(Buffer.concat(parts).equals(content)).toBe(true);
    const small = await client.uploadFile({ file: new File(["content"], "a.txt") });
    expect((small as Api.InputFile).md5Checksum).toBe("9a0364b9e99bb480dd25e1f0284c8555");
});

test("an object with the shape of a file is still read at once", async () => {
    const { client, parts } = uploading();
    const file = { name: "a.txt", size: 7, slice: () => "", arrayBuffer: async () => new TextEncoder().encode("content").buffer };
    await client.uploadFile({ file });
    expect(Buffer.concat(parts).toString()).toBe("content");
});
