import type { RequestBook } from "../requests/RequestBook";
import type { Pace } from "./Heartbeat";

const IN_USE_MS = 10_000;
const CALM_MS = 90_000;
const LATE_ANSWER_MS = 1_000;
const SLOWEST_LINE_BYTES_PER_MS = 1;

export class Activity {
    private usedAt = performance.now();
    private askedAt = -Infinity;
    private calmUntil = -Infinity;
    private watchfulUntil = -Infinity;
    private wasOnline = false;

    constructor(
        private readonly book: Pick<RequestBook, "size" | "oldest">,
        private readonly isPrimary: boolean,
        private readonly isAccountOnline: () => boolean
    ) {}

    begin(now: number) {
        this.usedAt = now;
    }

    use(now: number) {
        this.usedAt = this.askedAt = now;
    }

    calmDown(now: number) {
        this.calmUntil = now + CALM_MS;
    }

    isNeeded(now: number): boolean {
        return this.isAccountOnline() || this.isWorking(now);
    }

    pace(now: number, lastByteAt: number): Pace {
        const isOnline = (this.wasOnline = this.isAccountOnline());
        if (now < this.calmUntil) return "idle";
        if (now >= this.lateAt(lastByteAt)) this.watchfulUntil = now + IN_USE_MS;
        if (isOnline && this.isPrimary) return "active";
        return now < this.watchfulUntil || (isOnline && this.isWorking(now)) ? "busy" : "idle";
    }

    nextLookAt(now: number, lastByteAt: number): number {
        if (now < this.calmUntil) return this.calmUntil;
        if (this.wasOnline !== this.isAccountOnline()) return now;
        return now < this.watchfulUntil ? this.watchfulUntil : this.lateAt(lastByteAt);
    }

    restsAt(afterMs: number): number {
        return this.book.size ? Infinity : this.usedAt + afterMs;
    }

    private isWorking(now: number): boolean {
        return this.book.size > 0 || now - this.askedAt < IN_USE_MS;
    }

    private lateAt(lastByteAt: number): number {
        const oldest = this.book.size ? this.book.oldest : undefined;
        if (!oldest) return Infinity;
        const silentSince = Math.max(oldest.waitsSince, lastByteAt);
        return silentSince + LATE_ANSWER_MS + oldest.data.length / SLOWEST_LINE_BYTES_PER_MS;
    }
}
