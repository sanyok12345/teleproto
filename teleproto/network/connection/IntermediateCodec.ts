import { generateRandomBytes } from "../../Helpers";
import { Buffer, crypto } from "../../platform";
import { Connection, MAX_PACKET_LENGTH, PacketCodec } from "./Connection";
import { InvalidBufferError } from "../../errors";
import type { PacketReader } from "../transport/socket/types";

const QUICK_ACK = 0x80000000;
const TRANSPORT_ERRORS = new Set([-404, -429, -444]);
const MIN_MESSAGE_LENGTH = 16;
const PLAIN_HEAD = 20;
const ENCRYPTED_HEAD = 24;
const BLOCK = 16;

function framed(...parts: Buffer[]): Buffer {
    const length = Buffer.allocUnsafe(4);
    length.writeUInt32LE(parts.reduce((total, part) => total + part.length, 0), 0);
    return Buffer.concat([length, ...parts]);
}

export async function readIntermediateLength(reader: PacketReader): Promise<number> {
    while (true) {
        const head = await reader.readExactly(4);
        if (TRANSPORT_ERRORS.has(head.readInt32LE(0))) throw new InvalidBufferError(head);
        const length = head.readUInt32LE(0);
        if (length >= QUICK_ACK) continue;
        if (length > MAX_PACKET_LENGTH) throw new Error(`Invalid intermediate packet length: ${length}`);
        return length;
    }
}

export function checkTransportError(packet: Buffer) {
    if (packet.length < 4) throw new Error(`Invalid packet length: ${packet.length}`);
    const code = packet.readInt32LE(0);
    const isQuickAck = code === -1 && packet.length >= 8;
    if (code && !isQuickAck) throw new InvalidBufferError(packet.subarray(0, 4));
}

function messageLength(packet: Buffer): number {
    const isPlain = packet.readBigUInt64LE(0) === 0n;
    return isPlain ? PLAIN_HEAD + packet.readUInt32LE(PLAIN_HEAD - 4) : packet.length - ((packet.length - ENCRYPTED_HEAD) % BLOCK);
}

export class IntermediatePacketCodec extends PacketCodec {
    static readonly tag = Buffer.from("eeeeeeee", "hex");
    static readonly obfuscateTag = IntermediatePacketCodec.tag;

    encodePacket(data: Buffer): Buffer {
        return framed(data);
    }

    async readPacket(reader: PacketReader): Promise<Buffer> {
        while (true) {
            const packet = await reader.readExactly(await readIntermediateLength(reader));
            if (packet.length >= MIN_MESSAGE_LENGTH) return packet;
            checkTransportError(packet);
        }
    }
}

export class PaddedIntermediatePacketCodec extends IntermediatePacketCodec {
    static readonly tag = Buffer.from("dddddddd", "hex");
    static readonly obfuscateTag = PaddedIntermediatePacketCodec.tag;

    encodePacket(data: Buffer): Buffer {
        return framed(data, generateRandomBytes(crypto.randomInt(16)));
    }

    async readPacket(reader: PacketReader): Promise<Buffer> {
        const packet = await super.readPacket(reader);
        return packet.subarray(0, messageLength(packet));
    }
}

export class ConnectionTCPIntermediate extends Connection {
    PacketCodecClass = IntermediatePacketCodec;
}

export class ConnectionTCPPaddedIntermediate extends Connection {
    PacketCodecClass = PaddedIntermediatePacketCodec;

    get usesRandomPadding(): boolean {
        return true;
    }
}
