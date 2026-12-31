import { Writer } from "../binary/Writer";
import type { Reader } from "../binary/Reader";
import { Buffer, compression } from "../../platform";

const MIN_COMPRESS_SIZE = 128;
const SAMPLE_FROM_SIZE = 16384;
const SAMPLE_SIZE = 1024;
const MAX_RATIO = 0.9;

function compress(data: Buffer): Buffer | undefined {
    const compressed = compression.zlib(data);
    return compressed.length <= Math.floor(data.length * MAX_RATIO) ? compressed : undefined;
}

function pack(compressed: Buffer): Buffer {
    const writer = new Writer();
    writer.uint(GZIPPacked.CONSTRUCTOR_ID);
    writer.bytes(compressed);
    return writer.finish();
}

function unpack(compressed: Buffer): Buffer {
    try {
        return compression.gunzip(compressed);
    } catch {
        return Buffer.alloc(0);
    }
}

export class GZIPPacked {
    static readonly CONSTRUCTOR_ID = 0x3072cfa1;
    static readonly classType = "constructor";
    readonly CONSTRUCTOR_ID = GZIPPacked.CONSTRUCTOR_ID;
    readonly classType = "constructor";

    constructor(readonly data: Buffer) {}

    static gzipIfSmaller(contentRelated: boolean, data: Buffer, minSize = MIN_COMPRESS_SIZE): Buffer {
        if (!contentRelated || data.length < minSize) return data;
        const middle = (data.length - SAMPLE_SIZE) >> 1;
        if (data.length >= SAMPLE_FROM_SIZE && !compress(data.subarray(middle, middle + SAMPLE_SIZE))) return data;
        const compressed = compress(data);
        return compressed ? pack(compressed) : data;
    }

    static gzip(input: Buffer): Buffer {
        return compression.gzip(input);
    }

    static ungzip(input: Buffer): Buffer {
        return compression.gunzip(input);
    }

    toBytes(): Buffer {
        return pack(compression.zlib(this.data));
    }

    static read(reader: Reader): Buffer {
        if (reader.readInt(false) !== GZIPPacked.CONSTRUCTOR_ID) throw new Error("gzip_packed expected");
        return GZIPPacked.ungzip(reader.tgReadBytes());
    }

    static fromReader(reader: Reader): GZIPPacked {
        return new GZIPPacked(unpack(reader.tgReadBytes()));
    }
}
