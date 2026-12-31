import { expect, test } from "vitest";
import { AbridgedPacketCodec } from "../../../teleproto/network/connection/AbridgedCodec";
import { FullPacketCodec } from "../../../teleproto/network/connection/FullCodec";
import { IntermediatePacketCodec, PaddedIntermediatePacketCodec } from "../../../teleproto/network/connection/IntermediateCodec";
import { ByteStream } from "../../../teleproto/network/transport/socket/ByteStream";
import { InvalidChecksumError } from "../../../teleproto/errors";

function fragmented(bytes: Buffer) {
    const stream = new ByteStream();
    for (let offset = 0; offset < bytes.length; offset += 3) stream.push(bytes.subarray(offset, offset + 3));
    stream.end();
    return stream;
}

test.each([1, 68, 83, 108, 126, 127, 128, 8192])("round trips a fragmented abridged packet of %i words", async (size) => {
    const codec = new AbridgedPacketCodec();
    const body = Buffer.alloc(size * 4, 42);
    const packet = codec.encodePacket(body);
    expect(packet[0]).toBe(Math.min(127, size));
    if (size >= 127) expect(packet.readUIntLE(1, 3)).toBe(size);
    const decoded = await codec.readPacket(fragmented(packet));
    expect(decoded.equals(body)).toBe(true);
});

const int32 = (...values: number[]) => Buffer.from(Int32Array.from(values).buffer);
const framed = (body: Buffer) => new IntermediatePacketCodec().encodePacket(body);

for (const Codec of [AbridgedPacketCodec, FullPacketCodec, IntermediatePacketCodec, PaddedIntermediatePacketCodec]) {
    test(`propagates transport error codes for ${Codec.name}`, async () => {
        const codec = new Codec();
        for (const code of [404, 429, 444]) {
            await expect(codec.readPacket(fragmented(int32(-code)))).rejects.toMatchObject({ code });
        }
    });
}

for (const Codec of [IntermediatePacketCodec, PaddedIntermediatePacketCodec]) {
    test(`a short packet carries a transport error for ${Codec.name}`, async () => {
        for (const [code, ...rest] of [[404], [429, 1], [444, 1, 2], [-5]]) {
            const error = Buffer.concat([int32(-code, ...rest), Buffer.alloc(3)]);
            await expect(new Codec().readPacket(fragmented(framed(error)))).rejects.toMatchObject({ code });
        }
        for (const size of [0, 3]) await expect(new Codec().readPacket(fragmented(framed(Buffer.alloc(size))))).rejects.toThrow(/length/);
    });

    test(`${Codec.name} skips what needs no reaction`, async () => {
        const quickAck = int32(-5);
        const message = Buffer.alloc(72, 1);
        const stream = fragmented(Buffer.concat([quickAck, framed(int32(0)), framed(int32(-1, 5)), quickAck, framed(message)]));
        await expect(new Codec().readPacket(stream)).resolves.toEqual(message);
    });

    test(`${Codec.name} takes packets of up to 4 MB and 1020 bytes`, async () => {
        const largest = (4 << 20) + 1020;
        await expect(new Codec().readPacket(fragmented(int32(largest)))).rejects.toThrow("closed");
        await expect(new Codec().readPacket(fragmented(int32(largest + 1)))).rejects.toThrow(/length/);
    });
}

for (const [Codec, hex] of [
    [AbridgedPacketCodec, "7fffffff"],
    [AbridgedPacketCodec, "00"],
    [FullPacketCodec, "ffffff7f"],
    [FullPacketCodec, "08000000"],
    [IntermediatePacketCodec, "ffffff7f"],
    [PaddedIntermediatePacketCodec, "ffffff7f"],
] as const) {
    test(`rejects invalid ${Codec.name} length ${hex} before reading the body`, async () => {
        await expect(new Codec().readPacket(fragmented(Buffer.from(hex, "hex")))).rejects.toThrow(/length/i);
    });
}

test("rejects unaligned outgoing abridged packets", () => {
    expect(() => new AbridgedPacketCodec().encodePacket(Buffer.alloc(5))).toThrow(/length/i);
});

test("full packets advance the counter and detect a corrupted payload", async () => {
    const codec = new FullPacketCodec();
    const data = Buffer.alloc(128, 42);
    const first = codec.encodePacket(data);
    const second = codec.encodePacket(data);
    expect(first.readInt32LE(4)).toBe(0);
    expect(second.readInt32LE(4)).toBe(1);
    await expect(codec.readPacket(fragmented(first))).resolves.toEqual(data);
    second[10] ^= 1;
    await expect(codec.readPacket(fragmented(second))).rejects.toBeInstanceOf(InvalidChecksumError);
});

test("intermediate reads consume exactly one packet at a time", async () => {
    const codec = new IntermediatePacketCodec();
    const packets = [Buffer.alloc(24, 1), Buffer.alloc(100, 2)];
    const stream = fragmented(Buffer.concat(packets.map((p) => codec.encodePacket(p))));
    for (const packet of packets) await expect(codec.readPacket(stream)).resolves.toEqual(packet);
});

test.each([false, true])("removes all padding lengths from intermediate packets (encrypted %s)", async (encrypted) => {
    const codec = new PaddedIntermediatePacketCodec();
    const body = Buffer.alloc(encrypted ? 88 : 52, encrypted ? 1 : 0);
    if (!encrypted) body.writeUInt32LE(32, 16);
    for (let padding = 0; padding < 16; padding++) {
        const packet = new IntermediatePacketCodec().encodePacket(Buffer.concat([body, Buffer.alloc(padding, 0xff)]));
        await expect(codec.readPacket(fragmented(packet))).resolves.toEqual(body);
    }
});
