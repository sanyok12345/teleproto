export class Semaphore {
    private readonly waiting = new Set<() => void>();

    constructor(private free: number) {}

    async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        await this.enter(signal);
        try {
            return await task();
        } finally {
            this.leave();
        }
    }

    private async enter(signal?: AbortSignal) {
        signal?.throwIfAborted();
        if (this.free > 0) return void this.free--;
        await new Promise<void>((resolve, reject) => {
            const proceed = () => {
                signal?.removeEventListener("abort", giveUp);
                resolve();
            };
            const giveUp = () => {
                this.waiting.delete(proceed);
                reject(signal!.reason);
            };
            this.waiting.add(proceed);
            signal?.addEventListener("abort", giveUp, { once: true });
        });
    }

    private leave() {
        const [next] = this.waiting;
        if (!next) return void this.free++;
        this.waiting.delete(next);
        next();
    }
}
