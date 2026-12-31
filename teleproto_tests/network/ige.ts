import { createCipheriv, createDecipheriv, createHash } from "node:crypto";

const BLOCK = 16;

const xor = (left: Buffer, right: Buffer) => Buffer.from(left.map((byte, index) => byte ^ right[index]));

export const sha1 = (...parts: Buffer[]) => createHash("sha1").update(Buffer.concat(parts)).digest();
export const sha256 = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();

/** AES in the mode of the protocol, written block by block from its description, so that tests do not check the library against itself. */
export function ige(kind: "encrypt" | "decrypt", key: Buffer, iv: Buffer, data: Buffer): Buffer {
    const isEncrypting = kind === "encrypt";
    const aes = (isEncrypting ? createCipheriv : createDecipheriv)("aes-256-ecb", key, null).setAutoPadding(false);
    let [beforeOut, beforeIn] = isEncrypting ? [iv.subarray(0, BLOCK), iv.subarray(BLOCK)] : [iv.subarray(BLOCK), iv.subarray(0, BLOCK)];
    const blocks: Buffer[] = [];
    for (let at = 0; at < data.length; at += BLOCK) {
        const block = data.subarray(at, at + BLOCK);
        beforeOut = xor(aes.update(xor(block, beforeOut)), beforeIn);
        beforeIn = block;
        blocks.push(beforeOut);
    }
    return Buffer.concat(blocks);
}

/** The key and the vector of a packet: 0 for one that goes to the server, 8 for one that comes from it. */
export function packetKeys(key: Buffer, msgKey: Buffer, direction: 0 | 8) {
    const a = sha256(msgKey, key.subarray(direction, direction + 36));
    const b = sha256(key.subarray(direction + 40, direction + 76), msgKey);
    return {
        aesKey: Buffer.concat([a.subarray(0, 8), b.subarray(8, 24), a.subarray(24)]),
        iv: Buffer.concat([b.subarray(0, 8), a.subarray(8, 24), b.subarray(24)]),
    };
}
