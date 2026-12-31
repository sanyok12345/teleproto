import { TypeNotFoundError } from "../../../errors";
import { Api } from "../../../tl";
import { MAX_GAP_PAUSE_MS, nextRetryDelaySeconds } from "../retryPauses";
import type { AccountHost } from "../UpdatesHost";
import type { DifferenceRequest } from "./AccountBox";

const MAX_DATE = 2147483647;

function isInvalidPosition(error: unknown): boolean {
    return (error as { errorMessage?: string })?.errorMessage === "PERSISTENT_TIMESTAMP_INVALID";
}

export class AccountDifference {
    private task?: Promise<void>;
    private retryDelayS = 0;

    constructor(private readonly host: AccountHost) {}

    async fetchNow(): Promise<void> {
        this.host.box.fallBehind();
        this.host.box.requestDifference();
        this.host.pump();
        await this.task;
    }

    async whenIdle(): Promise<void> {
        await this.task;
    }

    fetchLater(): void {
        const { box } = this.host;
        if (box.isDifferencePlanned) return;
        box.fallBehind();
        box.requestDifference();
        box.postponeDifference(this.nextRetryDelay());
        this.host.pump();
    }

    start(request: DifferenceRequest): void {
        const task = this.fetch(request, this.host.generation());
        this.task = task;
        void task.finally(() => {
            if (this.task === task) this.task = undefined;
        });
    }

    async repair(pts: number): Promise<void> {
        const { host } = this;
        const generation = host.generation();
        let diff: Api.updates.TypeDifference;
        try {
            diff = await host.ask(new Api.updates.GetDifference({ pts, ptsLimit: 1, date: MAX_DATE, qts: 0, qtsLimit: 0 }));
        } catch {
            return;
        }
        if (!host.isCurrent(generation)) return;
        host.deliver(host.box.applyRepair(pts, diff));
        host.saveState();
        host.pump();
    }

    stop(): void {
        this.task = undefined;
        this.retryDelayS = 0;
    }

    private async fetch(request: DifferenceRequest, generation: number): Promise<void> {
        const { host } = this;
        let retryInMs: number | undefined;
        try {
            let next: DifferenceRequest | undefined = request;
            while (next) {
                try {
                    const diff = await host.ask(new Api.updates.GetDifference(next));
                    if (!host.isCurrent(generation)) return;
                    const result = host.box.applyDifference(diff);
                    host.deliver(result.updates);
                    host.saveState();
                    next = result.next;
                } catch (error) {
                    if (!(error instanceof TypeNotFoundError)) throw error;
                    host.client._log.warn(`Skipping missed updates that cannot be read: ${error}`);
                    const state = await host.ask(new Api.updates.GetState());
                    if (!host.isCurrent(generation)) return;
                    host.deliver(host.box.skipTo(state));
                    next = undefined;
                }
            }
        } catch (error) {
            if (!host.isCurrent(generation)) return;
            if (isInvalidPosition(error)) return host.startOver();
            retryInMs = this.retryAfter(error);
        }
        if (host.isCurrent(generation)) this.finish(retryInMs);
    }

    private retryAfter(error: unknown): number | undefined {
        const { updates, _log } = this.host.client;
        if (updates._suspendAuthorization(error)) return undefined;
        const delayMs = this.nextRetryDelay();
        _log.warn(`updates.getDifference failed: ${error}`);
        _log.debug(`Retrying updates.getDifference in ${Math.round(delayMs / 1000)}s`);
        return delayMs;
    }

    private finish(retryInMs?: number): void {
        const { host } = this;
        const { box } = host;
        host.deliver(box.endDifference(retryInMs));
        if (retryInMs === undefined) {
            if (box.hasGap) box.postponeDifference(Math.min(this.nextRetryDelay(), MAX_GAP_PAUSE_MS));
            else this.retryDelayS = 0;
        }
        host.saveState();
        host.pump();
    }

    private nextRetryDelay(): number {
        this.retryDelayS = nextRetryDelaySeconds(this.retryDelayS);
        return this.retryDelayS * 1000;
    }
}
