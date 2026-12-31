import { MediaAbortError } from "../../../errors";

interface Queue {
    active: number;
    waiters: (() => void)[];
}

export class DownloadPlace {
    private held = false;

    constructor(private readonly queue: Queue) {
        this.take();
    }

    take() {
        if (this.held) return;
        this.held = true;
        this.queue.active++;
    }

    give() {
        if (!this.held) return;
        this.held = false;
        this.queue.active--;
        this.queue.waiters.shift()?.();
    }
}

export class DownloadPlaces {
    private readonly queues = new Map<string, Queue>();

    async take(name: string, limit: number, signal?: AbortSignal): Promise<DownloadPlace> {
        const queue = this.queue(name);
        while (queue.active >= limit) {
            if (signal?.aborted) throw new MediaAbortError();
            await this.waitIn(queue, signal);
        }
        return new DownloadPlace(queue);
    }

    clear() {
        this.queues.clear();
    }

    private queue(name: string): Queue {
        let queue = this.queues.get(name);
        if (!queue) this.queues.set(name, (queue = { active: 0, waiters: [] }));
        return queue;
    }

    private waitIn({ waiters }: Queue, signal?: AbortSignal): Promise<void> {
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                waiters.splice(waiters.indexOf(wake), 1);
                reject(new MediaAbortError());
            };
            const wake = () => {
                signal?.removeEventListener("abort", onAbort);
                resolve();
            };
            waiters.push(wake);
            signal?.addEventListener("abort", onAbort, { once: true });
        });
    }
}
