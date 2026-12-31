import bigInt from "big-integer";
import { AuthKey } from "../../../crypto/AuthKey";
import { checkDhPrime, isDhValueInRange } from "../../../crypto/dhPrime";
import { Factorizator } from "../../../crypto/Factorizator";
import { IGE } from "../../../crypto/IGE";
import type { ServerKey } from "../../../crypto/RSA";
import { SecurityError } from "../../../errors";
import { bufferXor, generateRandomBytes, getByteArray, modExp, readBigIntFromBuffer, readBufferFromBigInt, sha1, sha256 } from "../../../Helpers";
import { Buffer } from "../../../platform";
import { toNativeBigInt } from "../../../platform/bigInt";
import type { Api } from "../../../tl";
import { Reader } from "../../../tl/binary/Reader";

const MAX_PQ_SIZE = 8;
const MAX_INNER_DATA_SIZE = 144;
const PADDED_INNER_DATA_SIZE = 192;
const DH_SIZE = 256;

function toBigInt(bytes: Buffer): bigint {
    return toNativeBigInt(readBigIntFromBuffer(bytes, false));
}

function factorsOf(product: bigInt.BigInteger) {
    try {
        return Factorizator.factorize(product);
    } catch {
        return { p: bigInt.one, q: product };
    }
}

export function factorize(pq: Buffer) {
    if (pq.length > MAX_PQ_SIZE || (pq.length === MAX_PQ_SIZE && pq[0] & 0x80)) throw new SecurityError("pq is too big");
    const { p, q } = factorsOf(readBigIntFromBuffer(pq, false));
    return { p: getByteArray(p), q: getByteArray(q) };
}

export function withAes(key: Buffer, iv: Buffer, use: (ige: IGE) => Buffer): Buffer {
    const ige = new IGE(key, iv);
    try {
        return use(ige);
    } finally {
        ige.dispose();
    }
}

export async function encryptInnerData(data: Buffer, { n, e }: ServerKey): Promise<Buffer> {
    if (data.length > MAX_INNER_DATA_SIZE) throw new SecurityError("The inner data is too long");
    const padded = Buffer.concat([data, generateRandomBytes(PADDED_INNER_DATA_SIZE - data.length)]);
    const reversed = Buffer.from(padded).reverse();
    for (;;) {
        const key = generateRandomBytes(32);
        const hashed = Buffer.concat([reversed, await sha256(Buffer.concat([key, padded]))]);
        const encrypted = withAes(key, Buffer.alloc(32), (ige) => ige.encryptIge(hashed));
        const message = readBigIntFromBuffer(Buffer.concat([bufferXor(key, await sha256(encrypted)), encrypted]), false);
        if (message.lesser(n)) return readBufferFromBigInt(modExp(message, bigInt(e), n), 256, false);
    }
}

export async function readHashed(answer: Buffer): Promise<unknown> {
    const reader = new Reader(answer);
    const hash = reader.read(20);
    const object = reader.tgReadObject();
    const end = reader.tellPosition();
    if (answer.length - end >= 16 || !hash.equals(await sha1(answer.subarray(20, end)))) throw new SecurityError("Invalid hash in encrypted answer");
    return object;
}

export function checkDhParams(prime: bigint, g: number, gA: bigint): void {
    checkDhPrime(prime, g);
    if (!isDhValueInRange(gA, prime)) throw new SecurityError("g_a is out of the allowed range");
}

export async function makeSecret({ g, gA, dhPrime, serverTime }: Api.ServerDHInnerData) {
    if (dhPrime.length !== DH_SIZE) throw new SecurityError("dh_prime has a wrong length");
    checkDhParams(toBigInt(dhPrime), g, toBigInt(gA));
    const prime = readBigIntFromBuffer(dhPrime, false);
    const b = readBigIntFromBuffer(generateRandomBytes(DH_SIZE), false);
    const gB = modExp(bigInt(g), b, prime);
    if (!isDhValueInRange(toNativeBigInt(gB), toNativeBigInt(prime))) throw new SecurityError("g_b is out of the allowed range");
    const authKey = new AuthKey();
    await authKey.setKey(readBufferFromBigInt(modExp(readBigIntFromBuffer(gA, false), b, prime), DH_SIZE, false));
    authKey.createdAt = serverTime;
    return { authKey, gB: getByteArray(gB) };
}
