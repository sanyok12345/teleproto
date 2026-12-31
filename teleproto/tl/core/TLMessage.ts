import type bigInt from "big-integer";
import type { Reader } from "../binary/Reader";

const CONTAINER_ID = 0x73f1f8dc;
const GZIP_PACKED_ID = 0x3072cfa1;
const RPC_RESULT_ID = 0xf35c6d01;
const MUST_BE_READABLE = new Set([CONTAINER_ID, GZIP_PACKED_ID, RPC_RESULT_ID]);

export class TLMessage {
    static readonly SIZE_OVERHEAD = 12;
    static readonly classType = "constructor";
    readonly classType = "constructor";

    constructor(
        readonly msgId: bigInt.BigInteger,
        readonly seqNo: number,
        public obj: unknown
    ) { }
}

export function readBody(reader: Reader, length: number): unknown {
    const start = reader.tellPosition();
    try {
        return reader.readMessageBody(length);
    } catch (error) {
        const isUnread = reader.tellPosition() === start;
        if (isUnread || MUST_BE_READABLE.has(reader.getBuffer().readUInt32LE(start))) throw error;
        return error;
    }
}
