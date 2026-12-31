import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { AuthKey } from "../../../../teleproto/crypto/AuthKey";
import { InvalidBufferError, SecurityError } from "../../../../teleproto/errors";
import { InvalidAuthKeyError, PACKET_HEAD, PacketCipher } from "../../../../teleproto/network/mtproto/packet/PacketCipher";
import { ige, packetKeys, sha1, sha256 } from "../../ige";

const KEY = randomBytes(256);
const KEY_ID = sha1(KEY).subarray(12, 20);
const HEAD = { salt: -5n, sessionId: 9n };
const MSG_ID = 7_000_000_000_000_000_001n;

const cipher = (key = KEY) => new PacketCipher(new AuthKey(key, sha1(key)));

function sealed(body: Buffer, hasRandomPadding = false): Buffer {
    const sealing = cipher();
    const packet = sealing.allocate(body.length, hasRandomPadding);
    body.copy(packet, PACKET_HEAD);
    return sealing.seal(packet, body.length, HEAD);
}

/** What the server makes of a packet. */
function readByServer(packet: Buffer) {
    const msgKey = packet.subarray(8, 24);
    const { aesKey, iv } = packetKeys(KEY, msgKey, 0);
    const plain = ige("decrypt", aesKey, iv, packet.subarray(24));
    expect(sha256(KEY.subarray(88, 120), plain).subarray(8, 24)).toEqual(msgKey);
    return { keyId: packet.subarray(0, 8), salt: plain.readBigInt64LE(0), sessionId: plain.readBigInt64LE(8), rest: plain.subarray(16) };
}

/** A packet as the server sends it. */
function sentByServer(body: Buffer, { padding = 12 + ((16 - ((44 + body.length) % 16)) % 16), length = body.length } = {}): Buffer {
    const head = Buffer.alloc(32);
    head.writeBigInt64LE(HEAD.salt, 0);
    head.writeBigInt64LE(HEAD.sessionId, 8);
    head.writeBigInt64LE(MSG_ID, 16);
    head.writeInt32LE(3, 24);
    head.writeInt32LE(length, 28);
    const plain = Buffer.concat([head, body, randomBytes(padding)]);
    const msgKey = sha256(KEY.subarray(96, 128), plain).subarray(8, 24);
    const { aesKey, iv } = packetKeys(KEY, msgKey, 8);
    return Buffer.concat([KEY_ID, msgKey, ige("encrypt", aesKey, iv, plain)]);
}

test.each([16, 500, 40_000])("the server reads a packet of %i bytes", (size) => {
    const body = randomBytes(size);
    const { keyId, salt, sessionId, rest } = readByServer(sealed(body));
    expect([keyId, salt, sessionId]).toEqual([KEY_ID, HEAD.salt, HEAD.sessionId]);
    expect(rest.subarray(0, size)).toEqual(body);
});

test.each([0, 16, 500, 40_000])("a packet of the server with %i bytes is read where it lies", (size) => {
    const body = randomBytes(size);
    const packet = sentByServer(body);
    const opened = cipher().open(packet);
    expect(opened).toEqual({ sessionId: HEAD.sessionId, msgId: MSG_ID, seqNo: 3, body });
    expect(opened.body.buffer).toBe(packet.buffer);
});

test("packets have few sizes, so that nobody can tell from them what is inside", () => {
    const sizes = new Set<number>();
    for (let length = 0; length <= 4000; length += 4) {
        const size = cipher().allocate(length, false).length - 24;
        const padding = size - 16 - length;
        expect(padding).toBeGreaterThanOrEqual(12);
        sizes.add(size);
    }
    expect([...sizes].slice(0, 12)).toEqual([64, 128, 192, 256, 384, 512, 768, 1024, 1280, 1728, 2176, 2624]);
});

test("where the connection wants it the padding is random", () => {
    const sizes = new Set(Array.from({ length: 200 }, () => cipher().allocate(100, true).length - 24));
    expect([...sizes].every((size) => size % 16 === 0 && size >= 116 + 12 && size <= 116 + 12 + 255 + 15)).toBe(true);
    expect(sizes.size).toBeGreaterThan(8);
});

test("the padding never shows what the memory held before", () => {
    const paddings = [cipher(), cipher()].map((sealing) => {
        const packet = sealing.allocate(100, false).fill(0xaa);
        return readByServer(sealing.seal(packet, 100, HEAD)).rest.subarray(100);
    });
    expect(paddings[0].equals(paddings[1])).toBe(false);
});

test("a padding of 12 to 1024 bytes is accepted, any other and a wrong length are refused", () => {
    const open = (body: number, change: Parameters<typeof sentByServer>[1]) => () => cipher().open(sentByServer(Buffer.alloc(body), change));
    for (let padding = 12; padding <= 1024; padding += 16) expect(open(4, { padding })().body).toHaveLength(4);
    for (const change of [{ padding: 1036 }, { padding: 12 + 16, length: 24 }, { length: 6 }, { length: -4 }, { length: 2 ** 31 - 4 }]) {
        expect(open(4, change)).toThrow("Invalid message length");
    }
});

test("bytes behind the last block are ignored, but count as padding", () => {
    const open = (padding: number, tail: number) => () => cipher().open(Buffer.concat([sentByServer(Buffer.alloc(16, 5), { padding }), randomBytes(tail)])).body;
    for (let tail = 1; tail < 16; tail++) expect(open(16, tail)()).toEqual(Buffer.alloc(16, 5));
    expect(open(1008, 15)()).toEqual(Buffer.alloc(16, 5));
    expect(open(1024, 1)).toThrow("Invalid message length");
});

test("a packet that was cut or changed anywhere is refused", () => {
    const packet = sentByServer(Buffer.alloc(40, 5));
    const errorOf = (bytes: Buffer) => {
        try {
            cipher().open(Buffer.from(bytes));
        } catch (error) {
            return error as Error;
        }
        return undefined;
    };
    for (let length = 0; length < packet.length; length++) {
        const error = errorOf(packet.subarray(0, length));
        expect(error, `cut at ${length}`).toBeInstanceOf(length < 8 ? InvalidBufferError : SecurityError);
        if (length >= 8) expect(error!.message).toBe(length < 72 ? "Invalid encrypted payload length" : "Received msg_key doesn't match with expected one");
    }
    for (let at = 0; at < packet.length; at++) {
        const changed = Buffer.from(packet);
        changed[at] ^= 1;
        expect(errorOf(changed), `changed at ${at}`).toBeInstanceOf(at < 8 ? InvalidAuthKeyError : SecurityError);
    }
    expect(errorOf(packet)).toBeUndefined();
});

test("a packet that is too short for a key is the code of an error", () => {
    const code = Buffer.alloc(4);
    code.writeInt32LE(-404);
    expect(() => cipher().open(code)).toThrow(expect.objectContaining({ code: 404 }));
});

test("without a key nothing is sealed or opened, a key that changes is noticed", async () => {
    const key = new AuthKey();
    const changing = new PacketCipher(key);
    expect(() => changing.open(sentByServer(Buffer.alloc(4)))).toThrow("Auth key unset");
    await key.setKey(randomBytes(256));
    expect(() => changing.open(sentByServer(Buffer.alloc(4)))).toThrow(InvalidAuthKeyError);
    await key.setKey(KEY);
    expect(changing.open(sentByServer(Buffer.alloc(4))).msgId).toBe(MSG_ID);
});
