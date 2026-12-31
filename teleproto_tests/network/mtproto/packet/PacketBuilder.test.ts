import { expect, test } from "vitest";
import { MessageIds } from "../../../../teleproto/network/mtproto/clock/MessageIds";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import { PacketBuilder } from "../../../../teleproto/network/mtproto/packet/PacketBuilder";
import { PACKET_HEAD, type PacketCipher } from "../../../../teleproto/network/mtproto/packet/PacketCipher";
import { MessageContainer } from "../../../../teleproto/tl/core";

const HEAD = { salt: 1n, sessionId: 2n };
const plain = {
    allocate: (length: number) => Buffer.alloc(PACKET_HEAD + length),
    seal: (packet: Buffer, length: number) => packet.subarray(PACKET_HEAD, PACKET_HEAD + length),
} as unknown as PacketCipher;

const builder = () => new PacketBuilder(new MessageIds(new ServerClock()), 0);

function read(bytes: Buffer) {
    return { msgId: bytes.readBigInt64LE(0), seqNo: bytes.readInt32LE(8), body: bytes.subarray(16, 16 + bytes.readInt32LE(12)), rest: bytes.subarray(16 + bytes.readInt32LE(12)) };
}

test("a message alone travels without a container", () => {
    const packet = builder();
    const msgId = packet.add([Buffer.from("ab"), Buffer.from("cdefgh")], { isContent: true });
    const message = read(packet.build(plain, HEAD, false));
    expect([message, packet.count, packet.envelope]).toEqual([{ msgId, seqNo: 1, body: Buffer.from("abcdefgh"), rest: Buffer.alloc(0) }, 1, {}]);
});

test("several messages share a container whose ID is above all of theirs", () => {
    const packet = builder();
    const ids = [packet.add([Buffer.from("one1")], { isContent: true }), packet.add([Buffer.from("two2")]), packet.add([Buffer.from("three333")], { isContent: true })];
    const envelope = read(packet.build(plain, HEAD, false));
    expect([envelope.body.readUInt32LE(0), envelope.body.readInt32LE(4), envelope.seqNo, envelope.rest.length]).toEqual([MessageContainer.CONSTRUCTOR_ID, 3, 4, 0]);
    let rest = envelope.body.subarray(8);
    const messages = ids.map(() => {
        const message = read(rest);
        rest = message.rest;
        return [message.msgId, message.seqNo, message.body.toString()];
    });
    expect(messages).toEqual([[ids[0], 1, "one1"], [ids[1], 2, "two2"], [ids[2], 3, "three333"]]);
    expect([ids[0] < ids[1] && ids[1] < ids[2] && ids[2] < envelope.msgId, packet.envelope.containerId]).toEqual([true, envelope.msgId]);
});

test("a message can be given the ID that it was packed with", () => {
    const packet = builder();
    expect(packet.add([Buffer.alloc(4)], { msgId: 12n })).toBe(12n);
    expect(read(packet.build(plain, HEAD, false)).msgId).toBe(12n);
});
