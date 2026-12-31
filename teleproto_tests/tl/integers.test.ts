import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { Factorizator } from "../../teleproto/crypto/Factorizator";
import { modExp, readBigIntFromBuffer, readBufferFromBigInt, toSignedLittleBuffer } from "../../teleproto/Helpers";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { packBotFileId, resolveBotFileId } from "../../teleproto/Utils";

test.each([
    [Api.InputDocument, "BQACAQAEA3JlZhVfjEA1mttiHcfxcw8hqM4"],
    [Api.InputPhoto, "AgACAQAEA3JlZhVfjEA1mttiHcfxcw8hqM4"],
] as const)("preserves file IDs and negative access hashes for %s", (Type, encoded) => {
    const media = new Type({
        id: bigInt("7123456789123456789"),
        accessHash: bigInt("-3555555555555555555"),
        fileReference: Buffer.from("ref"),
    });
    expect(packBotFileId(media)).toBe(encoded);
    const result = resolveBotFileId(encoded);
    expect(result).toBeInstanceOf(Type);
    expect(result?.id.equals(media.id)).toBe(true);
    expect(result?.accessHash.equals(media.accessHash)).toBe(true);
    expect(result?.fileReference).toEqual(media.fileReference);
});

test("integer helpers accept decimal strings, numbers and big-integer objects", () => {
    expect(toSignedLittleBuffer("1e3", 2)).toEqual(Buffer.from([0xe8, 3]));
    expect(toSignedLittleBuffer(-2, 2)).toEqual(Buffer.from([0xfe, 0xff]));
    const value = bigInt.one.shiftLeft(127).add(23);
    for (const little of [false, true]) {
        const bytes = readBufferFromBigInt(value, 16, little);
        expect(readBigIntFromBuffer(bytes, little).equals(value)).toBe(true);
    }
    expect(() => readBufferFromBigInt(value, 15)).toThrow(/Overflow/);
    expect(() => readBufferFromBigInt(bigInt.minusOne, 2)).toThrow(/unsigned/);
});

test("arithmetic results still expose big-integer methods", () => {
    const value = bigInt.one.shiftLeft(80).add(13);
    const modulus = bigInt.one.shiftLeft(127).prev();
    expect(modExp(value, bigInt(3), modulus).equals(value.pow(3).mod(modulus))).toBe(true);
    expect(modExp(value, bigInt.zero, modulus).isUnit()).toBe(true);
    expect(Factorizator.gcd(value, value.times(7)).equals(value)).toBe(true);
    const { p, q } = Factorizator.factorize(bigInt(17 * 23));
    expect([p.toJSNumber(), q.toJSNumber()]).toEqual([17, 23]);
});

test("keeps exact big-integer values and decimal strings at the TL and JSON boundaries", () => {
    const ids = ["7000000000000000001", "7000000000000000002", "-1"];
    const original = new Api.MsgsAck({ msgIds: ids.map((id) => bigInt(id)) });
    const decoded: Api.MsgsAck = new Reader(original.getBytes()).tgReadObject();
    expect(decoded.msgIds.every((value) => bigInt.isInstance(value))).toBe(true);
    expect(decoded.msgIds.map(String)).toEqual(ids);
    expect(JSON.parse(JSON.stringify(decoded)).msgIds).toEqual(ids);
    expect(decoded.getBytes()).toEqual(original.getBytes());
});
