import { Connection, MAX_PACKET_LENGTH, PacketCodec } from "./Connection";
import { InvalidBufferError } from "../../errors";
import type { PacketReader } from "../transport/socket/types";
import { Buffer } from "../../platform";

const TRANSPORT_ERROR_HEADS = new Set([0x6c, 0x53, 0x44]);
const TRANSPORT_ERROR_CODES = new Set([-404, -429, -444]);

export class AbridgedPacketCodec extends PacketCodec {
    static readonly tag = Buffer.from("ef", "hex");
    static readonly obfuscateTag = Buffer.from("efefefef", "hex");

    encodePacket(data: Buffer): Buffer {
        if (!data.length || data.length % 4 || data.length > MAX_PACKET_LENGTH) {
            throw new RangeError(`Invalid abridged packet length: ${data.length}`);
        }
        const words = data.length >> 2;
        const header = words < 127 ? 1 : 4;
        const packet = Buffer.allocUnsafe(header + data.length);
        if (header === 1) packet[0] = words;
        else packet.writeUInt32LE(((words << 8) | 0x7f) >>> 0, 0);
        data.copy(packet, header);
        return packet;
    }

    async readPacket(reader: PacketReader): Promise<Buffer> {
        const first = (await reader.readExactly(1))[0];
        if (!first || first > 0x7f) throw new Error(`Invalid abridged packet length prefix: ${first}`);
        if (first === 0x7f) {
            const length = (await reader.readExactly(3)).readUIntLE(0, 3) * 4;
            if (!length || length > MAX_PACKET_LENGTH) throw new Error(`Invalid abridged packet length: ${length}`);
            return reader.readExactly(length);
        }
        if (TRANSPORT_ERROR_HEADS.has(first)) {
            const tail = await reader.readExactly(3);
            const candidate = Buffer.concat([Buffer.from([first]), tail]);
            if (TRANSPORT_ERROR_CODES.has(candidate.readInt32LE(0))) throw new InvalidBufferError(candidate);
            return Buffer.concat([tail, await reader.readExactly((first << 2) - 3)]);
        }
        return reader.readExactly(first << 2);
    }
}

export class ConnectionTCPAbridged extends Connection {
    PacketCodecClass = AbridgedPacketCodec;
}
