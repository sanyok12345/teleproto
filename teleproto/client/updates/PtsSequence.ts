const GAP_TIMEOUT_UPDATE_COUNT = 20;

interface Pending<T> {
    pts: number;
    count: number;
    receivedAt: number;
    order: number;
    item?: T;
}

export class PtsSequence<T> {
    private value?: number;
    private readonly pending: Pending<T>[] = [];
    private order = 0;
    private fetching = false;
    private urgentAt?: number;
    private repairAt?: number;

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
        if (count > 0 && this.pending.some((entry) => entry.pts === pts && entry.count === count)) return [];
        this.pending.push({ pts, count, receivedAt: now, order: ++this.order, item });
        this.pending.sort((a, b) => a.pts - b.pts || b.count - a.count || a.order - b.order);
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
        const left = this.pending.filter(({ count }) => count > 0);
        this.clear();
        this.pending.push(...left);
        return applied;
    }

    postpone(until: number): void {
        for (const entry of this.pending) entry.receivedAt = until - this.gapWaitMs;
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
        return this.value;
    }

    private drain(now: number): T[] {
        if (this.fetching || this.value === undefined) return [];
        const applied: T[] = [];
        while (this.pending.length) {
            const entry = this.pending[0];
            if (entry.pts < this.value || (entry.count > 0 && entry.pts === this.value)) {
                this.pending.shift();
                continue;
            }
            if (this.value + entry.count !== entry.pts) break;
            this.pending.shift();
            this.value = entry.pts;
            if (entry.item !== undefined) applied.push(entry.item);
        }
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
        if (first.pts - first.count === this.value + 1) this.repairAt ??= now + this.repairWaitMs;
        else this.repairAt = undefined;
    }
}
