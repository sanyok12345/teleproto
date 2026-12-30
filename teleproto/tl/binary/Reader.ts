import bigInt = require("big-integer");
import type { BigInteger } from "big-integer";
import { TypeNotFoundError } from "../../errors/Common";
import { readBigIntFromBuffer } from "../../Helpers";
import { registry } from "../runtime/Registry";
import { Buffer } from "../../platform";

const BOOL_TRUE = 0x997275b5;
const BOOL_FALSE = 0xbc799737;
const VECTOR = 0x1cb5c415;
const LARGE_BUFFER = 8 * 1024;

export class Reader {
    private readonly stream: Buffer;
    private view?: DataView;
    offset = 0;

    constructor(data: Buffer) {
        this.stream = data;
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
        const value = signed ? this.stream.readInt32LE(this.offset) : this.stream.readUInt32LE(this.offset);
        this.offset += 4;
        return value;
    }

    readLong(signed = true): BigInteger {
        this.ensure(8);
        const view = (this.view ??= new DataView(this.stream.buffer, this.stream.byteOffset, this.stream.byteLength));
        const value = signed ? view.getBigInt64(this.offset, true) : view.getBigUint64(this.offset, true);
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
        if (length === -1) length = this.stream.length - this.offset;
        if (!Number.isSafeInteger(length) || length < 0) throw new RangeError("Invalid read length");
        if (checkLength) this.ensure(length);
        const result = this.stream.subarray(this.offset, this.offset + length);
        this.offset += result.length;
        return result;
    }

    getBuffer(): Buffer {
        return this.stream;
    }

    private readBytesLength(): number {
        const first = this.readByte();
        if (first === 255) throw new RangeError("Invalid TL bytes header");
        let length: number;
        let header: number;
        if (first === 254) {
            this.ensure(3);
            length = this.stream[this.offset] | (this.stream[this.offset + 1] << 8) | (this.stream[this.offset + 2] << 16);
            this.offset += 3;
            header = 4;
        } else {
            length = first;
            header = 1;
        }
        const padding = (4 - ((header + length) % 4)) % 4;
        this.ensure(length + padding);
        this.offset += length + padding;
        return length;
    }

    tgReadBytes(): Buffer {
        const start = this.offset;
        const length = this.readBytesLength();
        const from = start + (this.stream[start] === 254 ? 4 : 1);
        const data = this.stream.subarray(from, from + length);
        const capacity = data.buffer.byteLength;
        if (capacity <= LARGE_BUFFER || data.length * 8 > capacity) return data;
        const copy = Buffer.allocUnsafeSlow(data.length);
        data.copy(copy);
        return copy;
    }

    tgReadString(): string {
        const start = this.offset;
        const length = this.readBytesLength();
        if (length === 0) return "";
        const from = start + (this.stream[start] === 254 ? 4 : 1);
        return this.stream.toString("utf8", from, from + length);
    }

    tgReadBool(): boolean {
        const value = this.readInt(false);
        if (value === BOOL_TRUE) return true;
        if (value === BOOL_FALSE) return false;
        throw new Error(`Invalid boolean code ${value.toString(16)}`);
    }

    tgReadDate(): Date {
        return new Date(this.readInt() * 1000);
    }

    readMessageBody(length: number): unknown {
        if (length < 4 || length % 4) throw new RangeError(`Invalid message length: ${length}`);
        return new Reader(this.read(length)).tgReadObject();
    }

    tgReadObject(): any {
        const constructorId = this.readInt(false);
        if (constructorId === BOOL_TRUE) return true;
        if (constructorId === BOOL_FALSE) return false;
        if (constructorId === VECTOR) return this.tgReadVector(false);
        const type = registry.readerFor(constructorId);
        if (!type) {
            this.offset -= 4;
            throw new TypeNotFoundError(constructorId, this.stream.subarray(this.offset));
        }
        return type.fromReader(this);
    }

    readVectorLength(boxed = true, minItemSize = 4): number {
        if (boxed && this.readInt(false) !== VECTOR) throw new Error("Invalid constructor code, vector was expected");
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
