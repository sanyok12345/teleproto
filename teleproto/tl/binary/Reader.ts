import bigInt = require("big-integer");
import type { BigInteger } from "big-integer";
import { TypeNotFoundError } from "../../errors/Common";
import { readBigIntFromBuffer } from "../../Helpers";
import { registry } from "../runtime/Registry";
import { Buffer } from "../../platform";

const BOOL_TRUE = 0x997275b5 | 0;
const BOOL_FALSE = 0xbc799737 | 0;
const VECTOR = 0x1cb5c415;
const LARGE_PACKET = 8 * 1024;

function holdsLargePacketInMemory(bytes: Buffer): boolean {
    const packetSize = bytes.buffer.byteLength;
    return packetSize > LARGE_PACKET && bytes.length <= packetSize / 8;
}

function copyToOwnMemory(bytes: Buffer): Buffer {
    const copy = Buffer.allocUnsafeSlow(bytes.length);
    bytes.copy(copy);
    return copy;
}

export class Reader {
    private readonly stream: Buffer;
    private readonly view: DataView;
    offset = 0;

    constructor(data: Buffer) {
        this.stream = data;
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    }

    private ensure(bytes: number) {
        if (this.offset + bytes > this.stream.length) {
            throw new Error(
                `No more data left to read (need ${bytes}, got ${Math.max(0, this.stream.length - this.offset)})`
            );
        }
    }

    readByte(): number {
        this.ensure(1);
        return this.stream[this.offset++];
    }

    readInt(signed = true): number {
        this.ensure(4);
        const value = signed ? this.view.getInt32(this.offset, true) : this.view.getUint32(this.offset, true);
        this.offset += 4;
        return value;
    }

    readLong(signed = true): BigInteger {
        this.ensure(8);
        const value = signed ? this.view.getBigInt64(this.offset, true) : this.view.getBigUint64(this.offset, true);
        this.offset += 8;
        return bigInt(value);
    }

    readFloat(): number {
        this.ensure(4);
        const value = this.stream.readFloatLE(this.offset);
        this.offset += 4;
        return value;
    }

    readDouble(): number {
        this.ensure(8);
        const value = this.stream.readDoubleLE(this.offset);
        this.offset += 8;
        return value;
    }

    readLargeInt(bits: number, signed = true): BigInteger {
        if (bits === 64) return this.readLong(signed);
        return readBigIntFromBuffer(this.read(Math.floor(bits / 8)), true, signed);
    }

    read(length = -1, checkLength = true): Buffer {
        const wanted = length === -1 ? this.stream.length - this.offset : length;
        if (!Number.isSafeInteger(wanted) || wanted < 0) throw new RangeError("Invalid read length");
        if (checkLength) this.ensure(wanted);
        const result = this.stream.subarray(this.offset, this.offset + wanted);
        this.offset += result.length;
        return result;
    }

    getBuffer(): Buffer {
        return this.stream;
    }

    private readBytesLength(): number {
        const first = this.readByte();
        if (first === 255) throw new RangeError("Invalid TL bytes header");
        if (first < 254) return first;
        this.ensure(3);
        const length = this.stream.readUIntLE(this.offset, 3);
        this.offset += 3;
        return length;
    }

    private skipPadded(length: number, fieldStart: number): number {
        const start = this.offset;
        const padding = (4 - ((start + length - fieldStart) % 4)) % 4;
        this.ensure(length + padding);
        this.offset += length + padding;
        return start;
    }

    tgReadBytes(): Buffer {
        const fieldStart = this.offset;
        const length = this.readBytesLength();
        const start = this.skipPadded(length, fieldStart);
        const bytes = this.stream.subarray(start, start + length);
        return holdsLargePacketInMemory(bytes) ? copyToOwnMemory(bytes) : bytes;
    }

    tgReadString(): string {
        const fieldStart = this.offset;
        const length = this.readBytesLength();
        const start = this.skipPadded(length, fieldStart);
        return this.stream.toString("utf8", start, start + length);
    }

    tgReadBool(): boolean {
        const value = this.readInt();
        if (value === BOOL_TRUE) return true;
        if (value === BOOL_FALSE) return false;
        throw new Error(`Invalid boolean code ${(value >>> 0).toString(16)}`);
    }

    tgReadDate(): Date {
        return new Date(this.readInt() * 1000);
    }

    readMessageBody(length: number): unknown {
        if (length < 4 || length % 4) throw new RangeError(`Invalid message length: ${length}`);
        return new Reader(this.read(length)).tgReadObject();
    }

    tgReadObject(): any {
        const constructorId = this.readInt();
        if (constructorId === BOOL_TRUE) return true;
        if (constructorId === BOOL_FALSE) return false;
        if (constructorId === VECTOR) return this.tgReadVector(false);
        const type = registry.readerFor(constructorId);
        if (!type) {
            this.offset -= 4;
            throw new TypeNotFoundError(constructorId >>> 0, this.stream.subarray(this.offset));
        }
        return type.fromReader(this);
    }

    readVectorLength(boxed = true, minItemSize = 4): number {
        if (boxed && this.readInt() !== VECTOR) throw new Error("Invalid constructor code, vector was expected");
        const length = this.readInt();
        if (length < 0 || length * minItemSize > this.stream.length - this.offset) {
            throw new RangeError(`Invalid vector length: ${length}`);
        }
        return length;
    }

    tgReadVector(boxed = true): unknown[] {
        const length = this.readVectorLength(boxed);
        const items = new Array(length);
        for (let i = 0; i < length; i++) items[i] = this.tgReadObject();
        return items;
    }

    tellPosition(): number {
        return this.offset;
    }

    setPosition(position: number) {
        if (!Number.isSafeInteger(position) || position < 0 || position > this.stream.length) {
            throw new RangeError("Invalid reader position");
        }
        this.offset = position;
    }

    seek(offset: number) {
        this.setPosition(this.offset + offset);
    }
}
