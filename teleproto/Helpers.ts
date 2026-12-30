import { toNativeBigInt } from "./platform/bigInt";
import bigInt = require("big-integer");
import type { EntityLike } from "./define";
import type { Api } from "./tl";
import { Buffer, compression, crypto, timers } from "./platform";

export function asBuffer(bytes: Uint8Array): Buffer {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Reads the whole buffer as one integer. */
export function readBigIntFromBuffer(
    buffer: Buffer,
    little = true,
    signed = false
): bigInt.BigInteger {
    const bytes = Buffer.isBuffer(buffer) ? buffer : asBuffer(buffer);
    if (bytes.length === 8) {
        if (little) return bigInt(signed ? bytes.readBigInt64LE(0) : bytes.readBigUInt64LE(0));
        return bigInt(signed ? bytes.readBigInt64BE(0) : bytes.readBigUInt64BE(0));
    }
    const ordered = little ? Buffer.from(bytes).reverse() : bytes;
    const value = BigInt(`0x${ordered.toString("hex") || "0"}`);
    return bigInt(signed ? BigInt.asIntN(bytes.length * 8, value) : value);
}

export function escapeRegex(string: string) {
    return string.replace(/[-\/\\^$*+?.()|[\]{}]/g, "\\$&");
}

export function groupBy(list: any[], keyGetter: Function) {
    const map = new Map();
    list.forEach((item) => {
        const key = keyGetter(item);
        const group = map.get(key);
        if (group) group.push(item);
        else map.set(key, [item]);
    });
    return map;
}

/** Returns a copy of the object for printing, without `originalArgs` and the fields that start with an underscore. */
export function betterConsoleLog(object: { [key: string]: any }) {
    const toPrint: { [key: string]: any } = {};
    for (const key of Object.keys(object ?? {})) {
        if (!key.startsWith("_") && key !== "originalArgs") toPrint[key] = object[key];
    }
    return toPrint;
}

/** Whether the value is an array or an object with a `length` like one. */
export const isArrayLike = <T>(x: any): x is Array<T> =>
    x &&
    typeof x.length === "number" &&
    typeof x !== "function" &&
    typeof x !== "string";

function writeUnsignedLE(buffer: Buffer, value: bigint) {
    let rest = value;
    let offset = 0;
    for (; offset + 8 <= buffer.length; offset += 8, rest >>= 64n) buffer.writeBigUInt64LE(BigInt.asUintN(64, rest), offset);
    for (; offset < buffer.length; offset++, rest >>= 8n) buffer[offset] = Number(BigInt.asUintN(8, rest));
}

export function toSignedLittleBuffer(
    big: bigInt.BigInteger | string | number,
    number = 8
): Buffer {
    const buffer = Buffer.allocUnsafe(number);
    writeUnsignedLE(buffer, BigInt.asUintN(number * 8, toNativeBigInt(big)));
    return buffer;
}

/** Writes the integer into a buffer of `bytesNumber` bytes. Throws if it does not fit. */
export function readBufferFromBigInt(
    bigIntVar: bigInt.BigInteger,
    bytesNumber: number,
    little = true,
    signed = false
): Buffer {
    const value = toNativeBigInt(bigIntVar);
    const bits = bytesNumber * 8;
    const negative = value < 0n;
    const magnitude = negative ? -value - 1n : value;
    if (magnitude >> BigInt(bits)) {
        throw new Error("OverflowError: int too big to convert");
    }
    if (!signed && negative) {
        throw new Error("Cannot convert to unsigned");
    }
    const buffer = Buffer.allocUnsafe(bytesNumber);
    writeUnsignedLE(buffer, BigInt.asUintN(bits, value));
    return little ? buffer : buffer.reverse();
}

/** Generates a random long integer (8 bytes), which is optionally signed. */
export function generateRandomLong(signed = true) {
    return readBigIntFromBuffer(generateRandomBytes(8), true, signed);
}

/** Generates a random unsigned long integer (8 bytes). */
export function generateRandomBigInt() {
    return generateRandomLong(false);
}

/** Returns the remainder of `n / m` with the sign of `m`. */
export function mod(n: number, m: number) {
    return ((n % m) + m) % m;
}

/** Returns the remainder of `n / m` with the sign of `m`. */
export function bigIntMod(
    n: bigInt.BigInteger,
    m: bigInt.BigInteger
): bigInt.BigInteger {
    return n.remainder(m).add(m).remainder(m);
}

/** Generates the given number of random bytes. */
export function generateRandomBytes(count: number): Buffer {
    return crypto.randomBytes(count);
}

/**
 * Trims whitespace from both ends of the text and shifts the entities to match.
 */
export function stripText(text: string, entities: Api.TypeMessageEntity[]) {
    if (!entities || !entities.length) {
        return text.trim();
    }
    const start = text.length - text.trimStart().length;
    const end = Math.max(start, text.trimEnd().length);
    const kept = entities.filter((entity) => {
        const from = Math.max(entity.offset, start);
        const to = Math.min(entity.offset + entity.length, end);
        if (to <= from) return false;
        entity.offset = from - start;
        entity.length = to - from;
        return true;
    });
    entities.splice(0, entities.length, ...kept);
    return text.slice(start, end);
}

/** Generates the key data corresponding to the given nonces. */
export async function generateKeyDataFromNonce(
    serverNonceBigInt: bigInt.BigInteger,
    newNonceBigInt: bigInt.BigInteger
): Promise<{ key: Buffer; iv: Buffer }> {
    const serverNonce = toSignedLittleBuffer(serverNonceBigInt, 16);
    const newNonce = toSignedLittleBuffer(newNonceBigInt, 32);
    const [hash1, hash2, hash3] = await Promise.all([
        sha1(Buffer.concat([newNonce, serverNonce])),
        sha1(Buffer.concat([serverNonce, newNonce])),
        sha1(Buffer.concat([newNonce, newNonce])),
    ]);
    const keyBuffer = Buffer.concat([hash1, hash2.slice(0, 12)]);
    const ivBuffer = Buffer.concat([
        hash2.slice(12, 20),
        hash3,
        newNonce.slice(0, 4),
    ]);
    return {
        key: keyBuffer,
        iv: ivBuffer,
    };
}

export function convertToLittle(buf: Buffer): Buffer {
    const correct = Buffer.alloc(buf.length * 4);

    for (let i = 0; i < buf.length; i++) {
        correct.writeUInt32BE(buf[i], i * 4);
    }
    return correct;
}

/** Calculates the SHA1 digest for the given data. */
export function sha1(data: Buffer): Promise<Buffer> {
    return crypto.hash("sha1", data) as unknown as Promise<Buffer>;
}

/** Calculates the SHA256 digest for the given data. */
export function sha256(data: Buffer): Promise<Buffer> {
    return crypto.hash("sha256", data) as unknown as Promise<Buffer>;
}

/** Fast modular power for RSA: `a ** b % n`. */
export function modExp(
    a: bigInt.BigInteger,
    b: bigInt.BigInteger,
    n: bigInt.BigInteger
): bigInt.BigInteger {
    if (b.lesserOrEquals(bigInt.zero)) {
        return bigInt.one;
    }
    return bigInt(crypto.modPow(toNativeBigInt(a), toNativeBigInt(b), toNativeBigInt(n)));
}

/** Writes the integer in big-endian order into as many bytes as it needs. */
export function getByteArray(
    integer: bigInt.BigInteger | number,
    signed = false
): Buffer {
    const byteLength = Math.ceil(integer.toString(2).length / 8);
    return readBufferFromBigInt(typeof integer === "number" ? bigInt(integer) : integer, byteLength, false, signed);
}

export function returnBigInt(
    num: bigInt.BigInteger | string | number | bigint
) {
    return bigInt.isInstance(num) ? num : bigInt(num as string);
}

/** Returns the smallest integer of the list, or 0 if the list is empty. */
export function getMinBigInt(
    arrayOfBigInts: (bigInt.BigInteger | string)[]
): bigInt.BigInteger {
    if (!arrayOfBigInts.length) return bigInt.zero;
    return Array.from(arrayOfBigInts, returnBigInt).reduce((smallest, value) => (value.lesser(smallest) ? value : smallest));
}

/** Returns a random integer from `min` to `max`, both inclusive. */
export function getRandomInt(min: number, max: number): number {
    const lowest = Math.ceil(min);
    return Math.floor(Math.random() * (Math.floor(max) - lowest + 1)) + lowest;
}

/**
 * Sleeps a specified amount of time
 * @param ms - time in milliseconds
 * @param isUnref - lets the process exit before the time is over
 */
export const sleep = (ms: number, isUnref: boolean = false): Promise<unknown> => timers.sleep(ms, { ref: !isUnref });

/** Combines the bytes of two buffers of the same length with XOR. */
export function bufferXor(a: Buffer, b: Buffer): Buffer {
    const res = [];
    for (let i = 0; i < a.length; i++) {
        res.push(a[i] ^ b[i]);
    }
    return Buffer.from(res);
}

export function crc32(buf: Buffer | string, previous = 0) {
    return compression.crc32(buf, previous);
}

const unionIdCache = new Map<string, number>();

export function unionId(name: string): number {
    let id = unionIdCache.get(name);
    if (id === undefined) {
        id = crc32(name) >>> 0;
        unionIdCache.set(name, id);
    }
    return id;
}

export class TotalList<T> extends Array<T> {
    public total?: number;

    constructor() {
        super();
        this.total = 0;
    }
}

export const _EntityType = {
    USER: 0,
    CHAT: 1,
    CHANNEL: 2,
};
Object.freeze(_EntityType);

const ENTITY_TYPES = new Set(["Peer", "InputPeer", "InputUser", "InputChannel", "User", "Chat", "UserFull", "ChatFull"].map(unionId));

export function _entityType(entity: EntityLike) {
    if (typeof entity !== "object" || !("SUBCLASS_OF_ID" in entity)) {
        throw new Error(`${entity} is not a TLObject, cannot determine entity type`);
    }
    const name = ENTITY_TYPES.has(entity.SUBCLASS_OF_ID) ? entity.className : "";
    if (name.includes("User")) return _EntityType.USER;
    if (name.includes("Chat")) return _EntityType.CHAT;
    if (name.includes("Channel") || name.includes("Community")) return _EntityType.CHANNEL;
    if (name.includes("Self")) return _EntityType.USER;
    throw new Error(`${entity} does not have any entity type`);
}
