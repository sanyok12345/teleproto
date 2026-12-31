import type { PacketReader } from "./types";
import { Buffer } from "../../../platform";

const EMPTY = Buffer.alloc(0);

export class ByteQueue {
    private chunks: Buffer[] = [];
    private head = 0;
    private offset = 0;
    bytes = 0;

    get items() {
        return this.chunks.length - this.head;
    }

    push(data: Buffer) {
        if (!data.length) return;
        this.chunks.push(data);
        this.bytes += data.length;
    }

    take(count: number): Buffer {
        if (!Number.isSafeInteger(count) || count < 0) throw new RangeError("Invalid byte count");
        count = Math.min(count, this.bytes);
        if (!count) return EMPTY;
        const first = this.chunks[this.head];
        let out: Buffer;
        if (first.length - this.offset >= count) {
            out = count === first.length ? first : first.subarray(this.offset, this.offset + count);
            this.offset += count;
            if (this.offset === first.length) {
                this.chunks[this.head++] = EMPTY;
                this.offset = 0;
            }
        } else {
            out = Buffer.allocUnsafe(count);
            let written = 0;
            while (written < count) {
                const chunk = this.chunks[this.head];
                const n = Math.min(count - written, chunk.length - this.offset);
                chunk.copy(out, written, this.offset, this.offset + n);
                written += n;
                this.offset += n;
                if (this.offset === chunk.length) {
                    this.chunks[this.head++] = EMPTY;
                    this.offset = 0;
                }
            }
        }
        this.bytes -= count;
        if (!this.bytes) {
            this.chunks.length = 0;
            this.head = 0;
        } else if (this.head >= 128 && this.head * 2 >= this.chunks.length) {
            this.chunks = this.chunks.slice(this.head);
            this.head = 0;
        }
        return out;
    }

    clear() {
        this.chunks = [];
        this.head = 0;
        this.offset = 0;
        this.bytes = 0;
    }
}

export class SocketClosedError extends Error {
    constructor(message = "Socket was closed") {
        super(message);
        this.name = "SocketClosedError";
    }
}

interface PendingRead {
    min: number;
    max: number;
    resolve(data: Buffer): void;
    reject(error: Error): void;
}

export class ByteStream implements PacketReader {
    private readonly queue = new ByteQueue();
    private readonly readers: PendingRead[] = [];
    private error?: Error;
    lastDataAt = 0;
    bytesAt = -Infinity;

    get closed() {
        return this.error !== undefined;
    }

    get unreadBytes() {
        return this.queue.bytes;
    }

    push(data: Buffer) {
        if (this.error) return;
        this.lastDataAt = Date.now();
        this.bytesAt = performance.now();
        this.queue.push(data);
        this.drain();
    }

    end(error: Error = new SocketClosedError()) {
        this.error ??= error;
        this.drain();
    }

    read(n: number): Promise<Buffer> {
        return this.request(1, n);
    }

    readExactly(n: number): Promise<Buffer> {
        return this.request(n, n);
    }

    private request(min: number, max: number): Promise<Buffer> {
        if (!Number.isSafeInteger(max) || max < 0) return Promise.reject(new RangeError("Invalid read size"));
        if (!max) return Promise.resolve(EMPTY);
        if (!this.readers.length && this.queue.bytes >= min) return Promise.resolve(this.queue.take(max));
        if (this.error) return Promise.reject(this.error);
        return new Promise((resolve, reject) => this.readers.push({ min, max, resolve, reject }));
    }

    private drain() {
        let completed = 0;
        for (const reader of this.readers) {
            if (this.queue.bytes >= reader.min) reader.resolve(this.queue.take(reader.max));
            else if (this.error) reader.reject(this.error);
            else break;
            completed++;
        }
        if (completed === this.readers.length) this.readers.length = 0;
        else if (completed) this.readers.splice(0, completed);
    }
}
