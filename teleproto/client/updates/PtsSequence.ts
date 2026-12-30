const GAP_TIMEOUT_UPDATE_COUNT = 20;
const MAX_PENDING = 20_000;

interface Pending<T> {
    pts: number;
    count: number;
    receivedAt: number;
    item?: T;
}

export class PtsSequence<T> {
    private value?: number;
    private readonly pending: Pending<T>[] = [];
    private fetching = false;
    private urgentAt?: number;
    private repairAt?: number;
    private repairedPts?: number;

    constructor(
        private readonly gapWaitMs: number,
        private readonly repairWaitMs?: number,
    ) {}

    get pts(): number | undefined {
        return this.value;
    }

    get busy(): boolean {
        return this.fetching;
    }

    get pendingCount(): number {
        return this.pending.length;
    }

    get held(): T[] {
        return this.pending.flatMap(({ item }) => item ?? []);
    }

    set(pts: number): void {
        this.value = pts;
    }

    offer(pts: number, count: number, item: T | undefined, now: number): T[] {
        if (!Number.isSafeInteger(pts) || !Number.isSafeInteger(count) || pts < 0 || count < 0) return [];
        const value = this.value ?? Math.max(0, pts - count);
        this.value = value;
        if (pts < value || (count > 0 && pts === value)) return [];
        if (!this.fetching && value + count === pts) {
            this.value = pts;
            const applied = item === undefined ? [] : [item];
            return [...applied, ...this.drain(now)];
        }
        let index = this.pending.length;
        while (index > 0 && comesAfter(this.pending[index - 1], pts, count)) index--;
        const previous = this.pending[index - 1];
        if (count > 0 && previous?.pts === pts && previous.count === count) return [];
        this.pending.splice(index, 0, { pts, count, receivedAt: now, item });
        if (this.pending.length > MAX_PENDING) this.pending.splice(0, MAX_PENDING / 2);
        if (!this.fetching) {
            if (value + count > pts) this.urgentAt ??= now;
            this.armRepair(now);
        }
        return [];
    }

    begin(): void {
        this.fetching = true;
        this.urgentAt = this.repairAt = undefined;
    }

    end(now: number): T[] {
        this.fetching = false;
        const applied = this.drain(now);
        if (!this.pending.some(({ count }) => count > 0)) this.clear();
        return applied;
    }

    clear(): void {
        this.pending.length = 0;
        this.urgentAt = this.repairAt = undefined;
    }

    gapDeadline(): number | undefined {
        if (this.fetching || !this.pending.length) return undefined;
        if (this.urgentAt !== undefined) return this.urgentAt;
        let first = Infinity;
        for (const entry of this.pending.slice(0, GAP_TIMEOUT_UPDATE_COUNT)) first = Math.min(first, entry.receivedAt);
        return first + this.gapWaitMs;
    }

    repairDeadline(): number | undefined {
        return this.fetching ? undefined : this.repairAt;
    }

    takeRepair(): number | undefined {
        if (this.fetching || this.repairAt === undefined) return undefined;
        this.repairAt = undefined;
        this.repairedPts = this.value;
        return this.value;
    }

    private drain(now: number): T[] {
        if (this.fetching || this.value === undefined) return [];
        const applied: T[] = [];
        let index = 0;
        for (; index < this.pending.length; index++) {
            const entry = this.pending[index];
            if (entry.pts < this.value || (entry.count > 0 && entry.pts === this.value)) continue;
            if (this.value + entry.count !== entry.pts) break;
            this.value = entry.pts;
            if (entry.item !== undefined) applied.push(entry.item);
        }
        this.pending.splice(0, index);
        if (this.pending.length) {
            this.armRepair(now);
        } else {
            this.urgentAt = this.repairAt = undefined;
        }
        return applied;
    }

    private armRepair(now: number): void {
        const first = this.pending[0];
        if (this.repairWaitMs === undefined || this.value === undefined || !first) return;
        const single = first.pts - first.count === this.value + 1;
        if (!single) this.repairAt = undefined;
        else if (this.repairedPts !== this.value) this.repairAt ??= now + this.repairWaitMs;
    }
}

function comesAfter(entry: { pts: number; count: number }, pts: number, count: number): boolean {
    return entry.pts > pts || (entry.pts === pts && entry.count < count);
}
