import { expect, test } from "vitest";
import { AuthKey } from "../../teleproto/crypto/AuthKey";

test("plain bytes are taken as a key, without a copy", async () => {
    const bytes = new Uint8Array(256).fill(7);
    const [key, same] = [new AuthKey(), new AuthKey()];
    await key.setKey(bytes as Buffer);
    await same.setKey(Buffer.alloc(256, 7));
    expect([Buffer.isBuffer(key.getKey()), key.equals(same), key.keyId?.equals(same.keyId!)]).toEqual([true, true, true]);
    key.getKey()!.fill(0);
    expect(bytes[0]).toBe(0);
});

test("what is not bytes is refused as before", async () => {
    await expect(new AuthKey().setKey([1, 2, 3] as never)).rejects.toThrow("Expected an ArrayBuffer");
});
