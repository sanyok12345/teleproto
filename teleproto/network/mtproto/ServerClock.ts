const TOLERANCE_S = 5;
const EARLIEST_S = 1_500_000_000;
const LATEST_S = 2 ** 31;
const MAX_ABSENCE_S = 367 * 24 * 3600;

export interface ClockReading {
    server: number;
    local: number;
}

function localNow(): number {
    return Date.now() / 1000;
}

function uptime(): number {
    return performance.now() / 1000;
}

export class ServerClock {
    private startedAt = localNow() - uptime();
    private savedOffset = 0;
    private isConfirmed = false;

    constructor(private readonly onNews?: () => void) {}

    get offset(): number {
        return this.now() - localNow();
    }

    set offset(seconds: number) {
        this.startedAt = localNow() + seconds - uptime();
        this.confirm();
    }

    now(): number {
        return this.startedAt + uptime();
    }

    observe(time: number): void {
        if (!this.isConfirmed || time > this.now()) this.startedAt = time - uptime();
        this.confirm();
    }

    snapshot(): ClockReading | undefined {
        if (!this.isConfirmed) return undefined;
        this.savedOffset = this.offset;
        return { server: this.now(), local: localNow() };
    }

    restore({ server, local }: ClockReading): void {
        const passed = localNow() - local;
        if (this.isConfirmed || server < EARLIEST_S || server > LATEST_S || passed > MAX_ABSENCE_S) return;
        this.startedAt = server + Math.max(0, passed) - uptime();
        this.savedOffset = this.offset;
    }

    private confirm(): void {
        this.isConfirmed = true;
        if (Math.abs(this.offset - this.savedOffset) >= TOLERANCE_S) this.onNews?.();
    }
}
