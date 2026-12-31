import { expect, test } from "vitest";
import bigInt from "big-integer";
import { AuthKey } from "../../../../teleproto/crypto/AuthKey";
import { buildBindTempAuthKeyRequest, tempKeyLifetime } from "../../../../teleproto/network/mtproto/keyExchange/bindTemporaryKey";
import { Reader } from "../../../../teleproto/tl/binary/Reader";
import { ige, sha1 } from "../../ige";

const keyOf = (byte: number) => new AuthKey(Buffer.alloc(256, byte), sha1(Buffer.alloc(256, byte)));

/** Reads the proof as the server does: encrypted in the way of the first version of the protocol. */
function open(key: Buffer, encrypted: Buffer) {
    const msgKey = encrypted.subarray(8, 24);
    const [a, b, c, d] = [sha1(msgKey, key.subarray(0, 32)), sha1(key.subarray(32, 48), msgKey, key.subarray(48, 64)), sha1(key.subarray(64, 96), msgKey), sha1(msgKey, key.subarray(96, 128))];
    const aesKey = Buffer.concat([a.subarray(0, 8), b.subarray(8, 20), c.subarray(4, 16)]);
    const iv = Buffer.concat([a.subarray(8, 20), b.subarray(0, 8), c.subarray(16, 20), d.subarray(0, 8)]);
    const data = ige("decrypt", aesKey, iv, encrypted.subarray(24));
    const length = data.readInt32LE(28);
    expect(sha1(data.subarray(0, 32 + length)).subarray(4, 20)).toEqual(msgKey);
    const inner: any = new Reader(data.subarray(32, 32 + length)).tgReadObject();
    return { msgId: data.readBigInt64LE(16), seqNo: data.readInt32LE(24), padding: data.length - 32 - length, inner };
}

test("the proof of a temporary key names both keys, the session and the message it travels in", () => {
    const [permanent, temporary] = [keyOf(1), keyOf(2)];
    const request = buildBindTempAuthKeyRequest(permanent, temporary, bigInt(-5), bigInt("7000000000000000004"), 1_800_000_000);
    const { msgId, seqNo, padding, inner } = open(permanent.getKey()!, request.encryptedMessage);
    expect([msgId, seqNo, padding < 16]).toEqual([7_000_000_000_000_000_004n, 0, true]);
    const { nonce, tempAuthKeyId, permAuthKeyId, tempSessionId, expiresAt } = inner;
    expect([nonce, tempAuthKeyId, permAuthKeyId, tempSessionId, expiresAt].map(String)).toEqual([request.nonce, temporary.keyId, permanent.keyId, -5, 1_800_000_000].map(String));
    expect(`${request.permAuthKeyId}`).toBe(`${permanent.keyId}`);
    expect(request.encryptedMessage.readBigInt64LE(0).toString()).toBe(`${permanent.keyId}`);
});

test("without both keys there is no proof", () => {
    const build = (permanent: AuthKey, temporary: AuthKey) => () => buildBindTempAuthKeyRequest(permanent, temporary, bigInt(1), bigInt(4), 1);
    expect(build(new AuthKey(), keyOf(2))).toThrow("permanent key is not ready");
    expect(build(keyOf(1), new AuthKey())).toThrow("temporary key is not ready");
});

test("temporary keys live for 23 to 24 hours, each for another time", () => {
    const lifetimes = Array.from({ length: 200 }, tempKeyLifetime);
    expect(lifetimes.every((seconds) => seconds >= 23 * 3600 && seconds <= 24 * 3600)).toBe(true);
    expect(new Set(lifetimes).size).toBeGreaterThan(100);
});
