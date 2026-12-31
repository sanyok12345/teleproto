import { Buffer } from "../../../platform";
import type { RelayTerms } from "./relayGreeting";
import type { RelayOptions } from "./relayOptions";
import type { RelayRequests } from "./RelayRequests";

const MAX_FRAMES = 4096;

export interface LaneOwner {
    readonly options: RelayOptions;
    readonly requests: RelayRequests;
    readonly terms: RelayTerms;
    wake(): void;
    receive(batch: Buffer, lane: Lane): void;
    laneEnded(lane: Lane): void;
    laneBroke(lane: Lane): void;
    fail(error: Error): void;
}

export abstract class Lane {
    private readonly life = new AbortController();
    private readonly frames: Buffer[] = [];
    private bytes = 0;
    private movedAt = 0;
    private isSending = false;
    private isLeaving = false;

    constructor(
        readonly id: number,
        protected readonly relay: LaneOwner
    ) {}

    abstract start(): Promise<void>;

    get batchLimit(): number {
        return this.relay.terms.batchLimit;
    }

    get isFull(): boolean {
        return this.bytes >= this.batchLimit;
    }

    isStuck(now: number): boolean {
        return this.unsentBytes > 0 && now - this.movedAt > this.relay.options.requestTimeoutMs;
    }

    add(frame: Buffer) {
        if (!this.bytes) this.movedAt = performance.now();
        this.frames.push(frame);
        this.bytes += frame.length;
        queueMicrotask(() => this.flush());
    }

    endWhenSent() {
        this.isLeaving = true;
    }

    close() {
        this.life.abort();
        this.frames.length = 0;
        this.bytes = 0;
    }

    protected get signal(): AbortSignal {
        return this.life.signal;
    }

    protected get isClosed(): boolean {
        return this.signal.aborted;
    }

    protected get unsentBytes(): number {
        return this.bytes;
    }

    protected abstract send(batch: Buffer): Promise<void>;

    protected run(work: Promise<void>) {
        work.catch((error) => {
            if (!this.isClosed) this.relay.fail(error);
        });
    }

    private flush() {
        if (this.isSending || this.isClosed) return;
        this.isSending = true;
        this.run(this.sendAll());
    }

    private async sendAll() {
        while (this.frames.length) {
            const batch = this.nextBatch();
            await this.send(batch);
            if (this.isClosed) return;
            this.bytes -= batch.length;
            this.movedAt = performance.now();
            this.relay.wake();
        }
        this.isSending = false;
        if (this.isLeaving) this.relay.laneEnded(this);
    }

    private nextBatch(): Buffer {
        const most = Math.min(this.frames.length, MAX_FRAMES);
        let count = 0;
        let size = 0;
        while (count < most && size + this.frames[count].length <= this.batchLimit) size += this.frames[count++].length;
        if (!count) throw new Error("WEB proxy frame exceeds carrier batch limit");
        return Buffer.concat(this.frames.splice(0, count), size);
    }
}
