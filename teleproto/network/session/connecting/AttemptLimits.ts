type Limit = readonly [withinS: number, attempts: number];

const IDLE: Limit[] = [[1, 1], [4, 2], [8, 3]];
const NEEDED: Limit[] = [[1, 4], [5, 5]];
const AFTER_FLOOD: Limit[] = [[1, 1], [4, 2], [8, 3]];
const LONGEST_BACKOFF_S = 16;
const REMEMBERED = 5;

class Frequency {
    private at: number[] = [];

    constructor(private readonly limits: Limit[]) {}

    pause(now: number): number {
        return Math.max(0, ...this.limits.map(([withinS, attempts]) => (this.at[this.at.length - attempts] ?? -Infinity) + withinS * 1000 - now));
    }

    add(now: number) {
        this.at.push(now);
        this.at.splice(0, this.at.length - REMEMBERED);
    }

    clear() {
        this.at = [];
    }
}

export class AttemptLimits {
    private readonly idle = new Frequency(IDLE);
    private readonly needed = new Frequency(NEEDED);
    private readonly afterFlood = new Frequency(AFTER_FLOOD);
    private backoffS = 0;
    private backoffUntil = 0;
    private isNeeded = false;

    setNeeded(isNeeded: boolean) {
        if (isNeeded && !this.isNeeded) this.forget();
        this.isNeeded = isNeeded;
    }

    pause(now = performance.now()): number {
        const own = this.isNeeded ? this.needed.pause(now) : Math.max(this.idle.pause(now), this.backoffUntil - now);
        return Math.max(own, this.afterFlood.pause(now));
    }

    attempt(now = performance.now()) {
        (this.isNeeded ? this.needed : this.idle).add(now);
        if (this.isNeeded) return;
        this.backoffS = Math.min(LONGEST_BACKOFF_S, this.backoffS * 2 || 1);
        this.backoffUntil = (Math.floor(now / 1000) + this.backoffS) * 1000;
    }

    flooded(now = performance.now()) {
        this.afterFlood.add(now);
    }

    connected() {
        this.backoffS = this.backoffUntil = 0;
    }

    clear() {
        this.connected();
        for (const attempts of [this.idle, this.needed, this.afterFlood]) attempts.clear();
    }

    private forget() {
        this.connected();
        this.needed.clear();
    }
}
