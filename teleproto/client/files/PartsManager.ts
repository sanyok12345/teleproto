export const MIN_PART_SIZE = 64 * 1024;
export const MAX_PART_SIZE = 512 * 1024;
export const MAX_PART_COUNT = 4000;
export const MAX_PART_COUNT_PREMIUM = 8000;
const UNKNOWN_SIZE_PART = 128 * 1024;

export interface Part {
    id: number;
    offset: number;
    size: number;
}

export function choosePartSize(size: number | undefined, maxPartSize = MAX_PART_SIZE): number {
    if (size === undefined || size <= 0) return Math.min(UNKNOWN_SIZE_PART, maxPartSize);
    let partSize = MIN_PART_SIZE;
    while (Math.ceil(size / partSize) > MAX_PART_COUNT && partSize < MAX_PART_SIZE) partSize *= 2;
    return Math.min(partSize, Math.max(maxPartSize, MIN_PART_SIZE));
}

export interface PartsOptions {
    size?: number;
    expectedSize?: number;
    partSize: number;
    offset?: number;
    limit?: number;
}

const EMPTY = 0;
const PENDING = 1;
const READY = 2;

export class PartsManager {
    readonly partSize: number;
    private size?: number;
    private readonly sizeGiven: boolean;
    private readonly origin: number;
    private readonly firstPart = 0;
    private endPart: number;
    private readonly expectedEnd: number;
    private readonly status: number[] = [];
    private cursor: number;
    private readyBytes = 0;
    private aheadLimit = Infinity;

    constructor(opts: PartsOptions) {
        this.partSize = opts.partSize;
        this.size = opts.size;
        this.sizeGiven = opts.size !== undefined;
        this.origin = opts.offset ?? 0;
        this.cursor = 0;
        const windowEnd = opts.limit !== undefined ? Math.ceil(opts.limit / this.partSize) : Infinity;
        const fileEnd = this.size !== undefined ? Math.ceil(Math.max(0, this.size - this.origin) / this.partSize) : Infinity;
        this.endPart = Math.min(windowEnd, fileEnd);
        this.expectedEnd = Math.ceil(((opts.expectedSize ?? 0) - this.origin) / this.partSize);
    }

    get knownSize() {
        return this.size;
    }

    get downloadedBytes() {
        return this.readyBytes;
    }

    get partCount() {
        return Number.isFinite(this.endPart) ? this.endPart : undefined;
    }

    setAheadLimit(offset: number) {
        this.aheadLimit = offset;
    }

    private firstOpenPart(): number {
        while (this.cursor < this.endPart && this.status[this.cursor] === READY) this.cursor++;
        return this.cursor;
    }

    private plannedEnd(): number {
        const isEndKnown = Number.isFinite(this.endPart) || this.firstOpenPart() >= this.expectedEnd;
        return isEndKnown ? this.endPart : this.expectedEnd;
    }

    startPart(): Part | undefined {
        const end = this.plannedEnd();
        for (let id = this.firstOpenPart(); id < end; id++) {
            const offset = this.origin + id * this.partSize;
            if (offset >= this.aheadLimit) return undefined;
            if (this.size === undefined && id > this.readyPrefixPart() + 32) return undefined;
            if ((this.status[id] ?? EMPTY) !== EMPTY) continue;
            this.status[id] = PENDING;
            const size = this.size !== undefined ? Math.min(this.partSize, this.size - offset) : this.partSize;
            return { id, offset, size };
        }
        return undefined;
    }

    onPartOk(part: Part, received: number) {
        if (part.id >= this.endPart) return;
        if (received > this.partSize) throw new Error(`Part ${part.id} has ${received} bytes, more than the part size ${this.partSize}`);
        if (this.sizeGiven && this.size !== undefined) {
            const expected = Math.min(this.partSize, this.size - part.offset);
            if (received !== expected && part.id !== this.endPart - 1) {
                throw new Error(`Part ${part.id} has ${received} bytes, expected ${expected}`);
            }
            if (part.id === this.endPart - 1 && received < expected) this.size = part.offset + received;
        } else if (received < this.partSize) {
            this.size = part.offset + received;
            this.endPart = received === 0 ? part.id : part.id + 1;
        }
        this.status[part.id] = READY;
        this.readyBytes += received;
    }

    onPartFailed(part: Part) {
        if (this.status[part.id] === PENDING) this.status[part.id] = EMPTY;
        if (part.id < this.cursor) this.cursor = part.id;
    }

    isReady(): boolean {
        if (!Number.isFinite(this.endPart)) return false;
        for (let id = this.firstPart; id < this.endPart; id++) if (this.status[id] !== READY) return false;
        return true;
    }

    remainingBytes(): number {
        const plannedEnd = this.plannedEnd();
        const end = Math.min(plannedEnd, Math.ceil((this.aheadLimit - this.origin) / this.partSize));
        const most = Number.isFinite(plannedEnd) ? Infinity : 2;
        let parts = 0;
        for (let id = this.cursor; id < end && parts < most; id++) if (this.status[id] !== READY) parts++;
        return parts * this.partSize;
    }

    private readyPrefixPart(): number {
        let id = this.firstPart;
        while (this.status[id] === READY) id++;
        return id;
    }
}
