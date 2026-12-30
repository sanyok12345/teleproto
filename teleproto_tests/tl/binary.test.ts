import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, serializeBytes } from "../../teleproto/tl";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Writer } from "../../teleproto/tl/binary/Writer";

test.each([0, 1, 2, 3, 4, 252, 253, 254, 255, 256, 65536])("encodes %i bytes with the TL header and padding", (size) => {
    const input = Buffer.alloc(size, 0x81);
    const bytes = serializeBytes(input);
    const start = size < 254 ? 1 : 4;
    expect(bytes[0]).toBe(Math.min(size, 254));
    if (start === 4) expect(bytes.readUIntLE(1, 3)).toBe(size);
    expect(bytes.length).toBe(Math.ceil((start + size) / 4) * 4);
    expect(bytes.subarray(start + size).every((b) => b === 0)).toBe(true);
    const reader = new Reader(bytes);
    expect(reader.tgReadBytes().equals(input)).toBe(true);
    expect(reader.tellPosition()).toBe(bytes.length);
});

test.each(["", "A\0B", "ไทย🙂", "я".repeat(127), "選".repeat(1000)])("writes UTF-8 strings by byte length", (value) => {
    const writer = new Writer();
    writer.int(-1);
    writer.bytes(value);
    writer.uint(0xffffffff);
    const bytes = writer.finish();
    expect(bytes.subarray(4, -4).equals(serializeBytes(Buffer.from(value)))).toBe(true);
    const reader = new Reader(bytes);
    expect(reader.readInt()).toBe(-1);
    expect(reader.tgReadString()).toBe(value);
    expect(reader.readInt(false)).toBe(0xffffffff);
});

test.each([64, 128, 256])("round trips signed %i bit integers without losing precision", (bits) => {
    const high = bigInt.one.shiftLeft(bits - 1);
    for (const value of [high.negate(), bigInt.minusOne, bigInt.zero, high.prev()]) {
        const writer = new Writer();
        if (bits === 64) writer.long(value);
        else writer.largeInt(value, bits / 8);
        const reader = new Reader(writer.finish());
        expect(reader.readLargeInt(bits).equals(value)).toBe(true);
        reader.seek(-bits / 8);
        expect(reader.readLargeInt(bits, false).equals(value.isNegative() ? high.times(2).add(value) : value)).toBe(true);
    }
});

test("keeps a writer snapshot independent of later appends and input mutations", () => {
    const initial = Buffer.from([1, 2]);
    const writer = new Writer(initial);
    initial.fill(0);
    const snapshot = writer.getValue();
    writer.write(Buffer.alloc(4096, 3));
    expect(snapshot).toEqual(Buffer.from([1, 2]));
    snapshot.fill(0);
    expect(writer.finish().subarray(0, 3)).toEqual(Buffer.from([1, 2, 3]));
});

test("a file part just over 512 KiB does not retain a 1 MiB allocation", () => {
    const bytes = Buffer.alloc(512 * 1024, 42);
    const data = new Api.upload.SaveFilePart({ fileId: bigInt.one, filePart: 0, bytes }).getBytes();
    expect(data.buffer.byteLength).toBe(data.length);
    const decoded = new Reader(data).tgReadObject();
    expect(decoded.bytes.buffer).toBe(data.buffer);
    expect(decoded.bytes.equals(bytes)).toBe(true);
});

test("a small decoded field does not keep a large packet alive", () => {
    const packet = Buffer.alloc(512 * 1024);
    const info = Buffer.from("1234567890123456");
    const data = new Api.MsgsStateInfo({ reqMsgId: bigInt.one, info }).getBytes();
    data.copy(packet, 20);
    const reader = new Reader(packet.subarray(20, 20 + data.length));
    const decoded = reader.tgReadObject();
    expect(decoded.info.buffer).not.toBe(packet.buffer);
    expect(decoded.info).toEqual(info);
    expect(new Reader(packet).read(4).buffer).toBe(packet.buffer);
});

test("rejects a byte string larger than its 24 bit length before writing the header", () => {
    const writer = new Writer();
    expect(() => writer.bytes(Buffer.alloc(1 << 24))).toThrow(RangeError);
    expect(writer.finish()).toHaveLength(0);
});

test.each(["ff" + "00".repeat(255), "fe0100", "040102", "0101"])("rejects a malformed byte string %s", (hex) => {
    const reader = new Reader(Buffer.from(hex, "hex"));
    expect(() => reader.tgReadBytes()).toThrow();
});

test("truncated reads never include previous packet contents in errors", () => {
    const reader = new Reader(Buffer.from("private-content"));
    reader.read();
    expect(() => reader.readByte()).toThrow(/^No more data left to read \(need 1, got 0\)$/);
});

test("rejects invalid positions and keeps the cursor in bounds on partial reads", () => {
    const reader = new Reader(Buffer.from([0, 1, 2]));
    expect(() => reader.seek(-1)).toThrow(RangeError);
    expect(() => reader.setPosition(4)).toThrow(RangeError);
    expect(() => reader.read(-2)).toThrow(RangeError);
    expect(reader.read(10, false)).toEqual(reader.getBuffer());
    expect(reader.tellPosition()).toBe(3);
    reader.setPosition(0);
    expect(reader.readByte()).toBe(0);
});

test("a few bytes read from a large packet do not hold it", () => {
    const packet = Buffer.concat([serializeBytes(Buffer.alloc(25, 1)), serializeBytes(Buffer.alloc(30_000, 2)), Buffer.alloc(10_000)]);
    const reader = new Reader(packet);
    const [reference, photo] = [reader.tgReadBytes(), reader.tgReadBytes()];
    expect([reference.equals(Buffer.alloc(25, 1)), reference.buffer.byteLength]).toEqual([true, 25]);
    expect([photo.length, photo.buffer === packet.buffer]).toEqual([30_000, true]);
    const small = Buffer.from(new Uint8Array(serializeBytes(Buffer.alloc(25, 1))).buffer);
    expect(new Reader(small).tgReadBytes().buffer === small.buffer).toBe(true);
});
