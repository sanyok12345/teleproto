import { ProxyRejectedError } from "../../../errors";
import type { SessionOptions } from "../SessionOptions";
import { SessionStopped } from "../SessionStopped";

const MAX_PROXY_REFUSALS = 5;

export type RetryLimits = Pick<SessionOptions, "dcId" | "retries" | "reconnectRetries" | "autoReconnect">;

export class GiveUp {
    private failures = 0;
    private proxyRefusals = 0;
    private wasConnected = false;

    constructor(private readonly options: RetryLimits) {}

    get hasFailed(): boolean {
        return this.failures > 0;
    }

    get isLastAttempt(): boolean {
        return this.failures >= this.limit;
    }

    connected() {
        this.wasConnected = true;
        this.proxyRefusals = 0;
    }

    answered() {
        this.failures = 0;
    }

    attemptFailed(error: Error) {
        this.failures++;
        this.proxyRefusals = error instanceof ProxyRejectedError ? this.proxyRefusals + 1 : 0;
        const isRefused = this.proxyRefusals > (this.wasConnected ? MAX_PROXY_REFUSALS : 0);
        if (this.failures > this.limit || isRefused) throw new SessionStopped(error, "disconnected", this.wasConnected);
    }

    connectionLost() {
        const { dcId, autoReconnect = true } = this.options;
        if (!autoReconnect) throw new SessionStopped(new Error(`Connection to dc ${dcId} was lost`));
        if (++this.failures <= this.limit) return;
        throw new SessionStopped(new Error("Maximum reconnection retries reached. Aborting!"), "disconnected", true);
    }

    private get limit(): number {
        const { retries = Infinity, reconnectRetries = Infinity } = this.options;
        return this.wasConnected ? reconnectRetries : retries;
    }
}
