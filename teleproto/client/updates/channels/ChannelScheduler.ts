import { steadyNow, toClockTime } from "../steadyClock";

const MAX_GAP_FACTOR = 8;
const GAP_RECOVERY = 0.9;

interface Job {
    channelId: string;
    urgent: boolean;
    run: () => Promise<unknown>;
    resolve: (value: any) => void;
    reject: (error: unknown) => void;
}

export class ChannelPollCancelledError extends Error {
    constructor() {
        super("Channel polling cancelled");
        this.name = "AbortError";
    }
}

export class ChannelScheduler {
    private readonly queue: Job[] = [];
    private readonly active = new Set<Job>();
    private timer?: ReturnType<typeof setTimeout>;
    private running = false;
    private nextStartAt = 0;
    private pausedUntil = 0;
    private flooded = false;
    private gap: number;

    constructor(
        private readonly interval: number,
        private readonly concurrency: number,
    ) {
        this.gap = interval;
    }

    start(): void {
        this.running = true;
        this.pump();
    }

    stop(): void {
        this.running = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        for (const job of [...this.queue, ...this.active]) {
            job.reject(new ChannelPollCancelledError());
        }
        this.queue.length = 0;
        this.active.clear();
    }

    cancel(channelId: string): void {
        for (let index = this.queue.length - 1; index >= 0; index--) {
            const job = this.queue[index];
            if (job.channelId !== channelId) continue;
            this.queue.splice(index, 1);
            job.reject(new ChannelPollCancelledError());
        }
        this.pump();
    }

    pause(milliseconds: number): void {
        const now = steadyNow();
        if (now >= this.pausedUntil) this.gap = Math.min(this.gap * 2, Math.max(this.interval, 1) * MAX_GAP_FACTOR);
        this.flooded = true;
        this.pausedUntil = Math.max(this.pausedUntil, now + milliseconds);
        this.pump();
    }

    get state() {
        return {
            pendingRequests: this.queue.length,
            activeRequests: this.active.size,
            pausedUntil: this.pausedUntil > steadyNow() ? toClockTime(this.pausedUntil) : undefined,
            requestInterval: this.gap,
        };
    }

    schedule<T>(channelId: string, run: () => Promise<T>, urgent = false): Promise<T> {
        if (!this.running) return Promise.reject(new ChannelPollCancelledError());
        return new Promise<T>((resolve, reject) => {
            this.queue.push({ channelId, urgent, run, resolve, reject });
            this.pump();
        });
    }

    private pump(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.running || !this.queue.length || this.active.size >= this.concurrency) return;
        const index = this.nextIndex();
        if (index < 0) return;
        const isPaced = this.flooded || !this.queue[index].urgent;
        const delay = Math.max(isPaced ? this.nextStartAt : 0, this.pausedUntil) - steadyNow();
        if (delay > 0) {
            this.timer = setTimeout(() => {
                this.timer = undefined;
                this.pump();
            }, Math.min(delay, 2147483647));
            return;
        }
        const [job] = this.queue.splice(index, 1);
        this.active.add(job);
        this.nextStartAt = steadyNow() + this.gap;
        void Promise.resolve().then(() => {
            if (!this.running || !this.active.has(job)) throw new ChannelPollCancelledError();
            return job.run();
        }).then((value) => {
            this.gap = Math.max(this.interval, this.gap * GAP_RECOVERY);
            job.resolve(value);
        }, job.reject).finally(() => {
            this.active.delete(job);
            if (!this.queue.length && !this.active.size) this.flooded = false;
            this.pump();
        });
        this.pump();
    }

    private nextIndex(): number {
        const busy = new Set([...this.active].map(({ channelId }) => channelId));
        const urgent = this.queue.findIndex((job) => job.urgent && !busy.has(job.channelId));
        return urgent < 0 ? this.queue.findIndex((job) => !busy.has(job.channelId)) : urgent;
    }
}
