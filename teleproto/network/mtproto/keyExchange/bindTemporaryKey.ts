import type bigInt from "big-integer";
import type { AuthKey } from "../../../crypto/AuthKey";
import { IGE } from "../../../crypto/IGE";
import { generateRandomBytes, generateRandomLong, toSignedLittleBuffer } from "../../../Helpers";
import { Buffer, crypto } from "../../../platform";
import { Api } from "../../../tl";

const BLOCK_SIZE = 16;
const HEAD_SIZE = 32;

export function tempKeyLifetime(): number {
    return 23 * 3600 + crypto.randomInt(3601);
}

function sha1(...parts: Buffer[]): Buffer {
    return crypto.hash("sha1", Buffer.concat(parts));
}

function sealWithFirstVersion(key: Buffer, message: Buffer): Buffer {
    const msgKey = sha1(message).subarray(4, 20);
    const a = sha1(msgKey, key.subarray(0, 32));
    const b = sha1(key.subarray(32, 48), msgKey, key.subarray(48, 64));
    const c = sha1(key.subarray(64, 96), msgKey);
    const d = sha1(msgKey, key.subarray(96, 128));
    const aesKey = Buffer.concat([a.subarray(0, 8), b.subarray(8, 20), c.subarray(4, 16)]);
    const cipher = new IGE(aesKey, Buffer.concat([a.subarray(8, 20), b.subarray(0, 8), c.subarray(16, 20), d.subarray(0, 8)]));
    const padded = Buffer.concat([message, generateRandomBytes(-message.length & (BLOCK_SIZE - 1))]);
    const encrypted = cipher.encryptIge(padded, padded);
    cipher.dispose();
    return Buffer.concat([msgKey, encrypted]);
}

export function buildBindTempAuthKeyRequest(
    permKey: AuthKey,
    tempKey: AuthKey,
    tempSessionId: bigInt.BigInteger,
    msgId: bigInt.BigInteger,
    expiresAt: number
): Api.auth.BindTempAuthKey {
    const key = permKey.getKey();
    if (!key || !permKey.keyId) throw new Error("bindTempAuthKey: permanent key is not ready");
    if (!tempKey.keyId) throw new Error("bindTempAuthKey: temporary key is not ready");
    const nonce = generateRandomLong(true);
    const inner = new Api.BindAuthKeyInner({ nonce, tempAuthKeyId: tempKey.keyId, permAuthKeyId: permKey.keyId, tempSessionId, expiresAt }).getBytes();
    const head = Buffer.alloc(HEAD_SIZE);
    generateRandomBytes(16).copy(head, 0);
    toSignedLittleBuffer(msgId, 8).copy(head, 16);
    head.writeInt32LE(inner.length, 28);
    const encryptedMessage = Buffer.concat([toSignedLittleBuffer(permKey.keyId, 8), sealWithFirstVersion(key, Buffer.concat([head, inner]))]);
    return new Api.auth.BindTempAuthKey({ permAuthKeyId: permKey.keyId, nonce, expiresAt, encryptedMessage });
}
