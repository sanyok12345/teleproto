import { gapDeadlineOf } from "./deadlines";

const MAX_WAITING = 20_000;

export interface Container<T> {
    seqStart: number;
    seq: number;
    date: number;
    receivedAt: number;
    items: T[];
}

export class ContainerSequence<T> {
    seq = 0;
    date = 0;
    behindSince?: number;
    private waiting: Container<T>[] = [];
    private fetching = false;

    constructor(private readonly gapWaitMs: number) {}

    get waitingCount(): number {
        return this.waiting.length;
    }

    set({ seq, date }: { seq: number; date: number }): void {
        this.seq = seq;
        this.date = date;
    }

    offer(container: Container<T>, now: number): T[] {
        return [...this.apply(container, now), ...this.drain(now)];
    }

    begin(): void {
        this.fetching = true;
    }

    end(now: number): T[] {
        this.fetching = false;
        return this.drain(now);
    }

    reset(): void {
        this.fetching = false;
        this.waiting.length = 0;
    }

    dropAhead(): void {
        this.waiting = this.waiting.filter((container) => !this.isAhead(container));
    }

    gapDeadline(): number | undefined {
        return this.fetching ? undefined : gapDeadlineOf(this.waiting, this.gapWaitMs);
    }

    private isAhead({ seqStart }: Container<T>): boolean {
        return seqStart > this.seq + 1;
    }

    private apply(container: Container<T>, now: number): T[] {
        const { seqStart, seq, date, items } = container;
        const isOld = seqStart !== 0 && seqStart <= this.seq;
        if (isOld || (seq === 0 && !items.length)) return [];
        if (this.fetching || this.isAhead(container)) {
            this.hold(container);
            return [];
        }
        if (seq === 0) return items;
        this.seq = seq;
        if (this.behindSince === undefined && date > this.date && date <= now / 1000 + 1) this.date = date;
        return items;
    }

    private hold(container: Container<T>): void {
        const { seqStart, seq } = container;
        const isHeld = seqStart !== 0 && this.waiting.some((other) => other.seqStart === seqStart && other.seq === seq);
        if (isHeld) return;
        if (this.waiting.length >= MAX_WAITING) this.waiting.shift();
        this.waiting.push(container);
    }

    private drain(now: number): T[] {
        if (this.fetching) return [];
        this.waiting.sort((a, b) => a.seqStart - b.seqStart);
        const items: T[] = [];
        while (this.waiting.length && !this.isAhead(this.waiting[0])) items.push(...this.apply(this.waiting.shift()!, now));
        return items;
    }
}
