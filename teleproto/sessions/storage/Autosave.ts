const PAUSE_MS = 1000;
const MAX_PAUSE_MS = 30_000;
const PAUSE_FACTOR = 20;

export class Autosave {
    private timer?: NodeJS.Timeout;
    private last: Promise<unknown> = Promise.resolve();
    private next?: Promise<void>;
    private isOver = false;
    private pauseMs = PAUSE_MS;
    private failure?: { reason: unknown };

    constructor(private readonly save: () => Promise<void>) {}

    soon(): void {
        this.isOver = false;
        if (this.timer) return;
        this.timer = setTimeout(() => this.round().catch(() => this.isOver || this.soon()), this.pauseMs);
        this.timer.unref?.();
    }

    now(): Promise<void> {
        this.isOver = true;
        return this.round();
    }

    afterLast(task: () => Promise<void>): Promise<void> {
        const running = this.last.then(task);
        this.last = running.catch(() => {});
        return running;
    }

    throwFailure(): void {
        const failure = this.failure;
        this.failure = undefined;
        if (failure) throw failure.reason;
    }

    private round(): Promise<void> {
        this.next ??= this.afterLast(() => {
            this.next = undefined;
            clearTimeout(this.timer);
            this.timer = undefined;
            return this.attempt();
        });
        return this.next;
    }

    private async attempt(): Promise<void> {
        const startedAt = performance.now();
        try {
            await this.save();
            this.failure = undefined;
            this.pauseMs = Math.min(Math.max(PAUSE_FACTOR * (performance.now() - startedAt), PAUSE_MS), MAX_PAUSE_MS);
        } catch (error) {
            this.failure = { reason: error };
            this.pauseMs = Math.min(2 * this.pauseMs, MAX_PAUSE_MS);
            throw error;
        }
    }
}
