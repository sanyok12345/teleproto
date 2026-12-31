import {
    readBigIntFromBuffer,
    readBufferFromBigInt,
    sha1,
    sleep,
    toSignedLittleBuffer,
} from "../Helpers";
import { Reader } from "../tl/binary/Reader";
import bigInt from "big-integer";
import { Buffer } from "../platform";

function asBuffer(bytes: Uint8Array): Buffer {
    if (Buffer.isBuffer(bytes) || !ArrayBuffer.isView(bytes)) return bytes as Buffer;
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export class AuthKey {
    private _key?: Buffer;
    private _hash?: Buffer;
    private auxHash?: bigInt.BigInteger;
    keyId?: bigInt.BigInteger;
    /** When the key was made, in seconds by the clock of the server. 0 if that is not known. */
    createdAt = 0;

    constructor(value?: Buffer, hash?: Buffer) {
        if (!hash || !value) return;
        this._key = value;
        this.useHash(hash);
    }

    async setKey(value?: Buffer | AuthKey) {
        this.createdAt = value instanceof AuthKey ? value.createdAt : 0;
        if (!value || value instanceof AuthKey) {
            this._key = value?._key;
            this._hash = value?._hash;
            this.auxHash = value?.auxHash;
            this.keyId = value?.keyId;
            return;
        }
        const key = asBuffer(value);
        this._key = key;
        this.useHash(await sha1(key));
    }

    private useHash(hash: Buffer) {
        this._hash = hash;
        const reader = new Reader(hash);
        this.auxHash = reader.readLong(false);
        reader.read(4);
        this.keyId = reader.readLong(false);
    }

    async waitForKey() {
        while (!this.keyId) {
            if (!this._key) {
                throw new Error("Auth key is unset");
            }
            await sleep(20);
        }
    }

    getKey(): Buffer | undefined {
        return this._key;
    }

    /** Calculates `newNonceHash1`, `newNonceHash2` or `newNonceHash3`, with which the server ends the key exchange. */
    async calcNewNonceHash(
        newNonce: bigInt.BigInteger,
        number: number
    ): Promise<bigInt.BigInteger> {
        if (!this.auxHash) throw new Error("Auth key not set");
        const nonce = toSignedLittleBuffer(newNonce, 32);
        const answer = Buffer.alloc(1);
        answer.writeUInt8(number, 0);
        const hash = await sha1(Buffer.concat([nonce, answer, readBufferFromBigInt(this.auxHash, 8, true)]));
        return readBigIntFromBuffer(hash.subarray(4, 20), true, true);
    }

    equals(other: AuthKey) {
        return (
            other instanceof this.constructor &&
            this._key &&
            Buffer.isBuffer(other.getKey()) &&
            other.getKey()?.equals(this._key)
        );
    }
}
