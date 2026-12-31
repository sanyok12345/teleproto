interface Job {
    run: () => Promise<void>;
    resolve: () => void;
    reject: (error: unknown) => void;
    next?: Job;
}

interface Lane {
    running: Job;
    last: Job;
}

export class UpdateLanes {
    private readonly lanes = new Map<string, Lane>();

    add(key: string, run: () => Promise<void>): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const job: Job = { run, resolve, reject };
            const lane = this.lanes.get(key);
            if (lane) lane.last = lane.last.next = job;
            else void this.drain(key, { running: job, last: job });
        });
    }

    clear(): void {
        for (const lane of this.lanes.values()) {
            for (let job = lane.running.next; job; job = job.next) job.resolve();
            lane.last = lane.running;
            lane.running.next = undefined;
        }
    }

    private async drain(key: string, lane: Lane): Promise<void> {
        this.lanes.set(key, lane);
        for (let job: Job | undefined = lane.running; job; job = job.next) {
            lane.running = job;
            await job.run().then(job.resolve, job.reject);
        }
        this.lanes.delete(key);
    }
}
