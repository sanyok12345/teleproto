import type bigInt from "big-integer";
import type { Reader } from "../binary/Reader";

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
        if (reader.tellPosition() === start) throw error;
        return error;
    }
}
