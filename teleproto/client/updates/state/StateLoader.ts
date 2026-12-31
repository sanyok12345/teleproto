import { Api } from "../../../tl";
import { nextRetryDelaySeconds } from "../retryPauses";
import type { AccountHost } from "../UpdatesHost";
import type { AccountDifference } from "./AccountDifference";

export class StateLoader {
    private task?: Promise<void>;
    private retryTimer?: NodeJS.Timeout;
    private retryDelayS = 0;

    constructor(
        private readonly host: AccountHost,
        private readonly difference: AccountDifference
    ) {}

    get isWaiting(): boolean {
        return this.retryTimer !== undefined;
    }

    async load(): Promise<void> {
        if (this.task) return this.task;
        const { client, box, generation, isCurrent } = this.host;
        if (box.state || !isCurrent(generation()) || client.updates.authorizationError) return;
        this.cancelRetry();
        const task = this.read(generation());
        this.task = task;
        try {
            await task;
        } finally {
            if (this.task === task) this.task = undefined;
        }
    }

    stop(): void {
        this.task = undefined;
        this.retryDelayS = 0;
        this.cancelRetry();
    }

    private cancelRetry(): void {
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    }

    private async read(generation: number): Promise<void> {
        const { host } = this;
        const { client, box } = host;
        host.markActive();
        try {
            const stored = client.session.getUpdateState();
            const isStored = !!stored && stored.pts > 0;
            const isResumed = isStored && client._catchUp;
            if (isResumed) {
                client._log.info(`Resuming updates from saved state pts=${stored.pts} qts=${stored.qts} date=${stored.date}`);
                box.restore(stored);
            } else if (isStored) {
                client._log.info("Skipping the updates missed while offline");
            }
            const state = isResumed ? stored : await host.ask(new Api.updates.GetState());
            if (!host.isCurrent(generation)) return;
            this.retryDelayS = 0;
            host.deliver(box.setState(state));
            host.saveState();
            if (isResumed) await this.difference.fetchNow();
            else host.pump();
        } catch (error) {
            if (host.isCurrent(generation)) this.retryAfter(error);
        }
    }

    private retryAfter(error: unknown): void {
        const { client } = this.host;
        const { code, seconds = 0 } = (error ?? {}) as { code?: number; seconds?: number };
        if (client.updates._suspendAuthorization(error) || code === 401) return;
        this.retryDelayS = nextRetryDelaySeconds(this.retryDelayS);
        const pauseS = Math.max(this.retryDelayS, seconds);
        client._log.warn(`updates.getState failed, retrying in ${Math.round(pauseS)}s: ${error}`);
        this.retryTimer = setTimeout(() => void this.load(), pauseS * 1000);
        this.retryTimer.unref?.();
    }
}
