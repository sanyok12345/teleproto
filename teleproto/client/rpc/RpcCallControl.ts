import { timers } from "../../platform";
import type { Api } from "../../tl";
import { untilAborted } from "../../extensions/untilAborted";

export class RpcCallControl {
    private controller?: AbortController;
    private timer?: ReturnType<typeof setTimeout>;
    private readonly detach?: () => void;

    constructor(options: Api.ApiCallOptions) {
        for (const key of ["dcId", "maxRetryCount", "timeout", "floodSleepThreshold"] as const) {
            const value = options[key];
            if (value === undefined) continue;
            const minimum = key === "dcId" || key === "timeout" ? 1 : 0;
            if (!Number.isSafeInteger(value) || value < minimum || (key === "timeout" && value > 2147483647)) {
                throw new RangeError(`Invalid RPC option ${key}: ${value}`);
            }
        }
        const { abortSignal, timeout } = options;
        if (!abortSignal && timeout === undefined) return;
        const controller = new AbortController();
        this.controller = controller;
        if (abortSignal) {
            if (abortSignal.aborted) {
                controller.abort(abortSignal.reason);
                return;
            }
            const onAbort = () => controller.abort(abortSignal.reason);
            abortSignal.addEventListener("abort", onAbort, { once: true });
            this.detach = () => abortSignal.removeEventListener("abort", onAbort);
        }
        if (timeout !== undefined) {
            this.timer = setTimeout(() => {
                const error = new Error(`RPC timed out after ${timeout}ms`);
                error.name = "TimeoutError";
                controller.abort(error);
            }, timeout);
        }
    }

    get signal(): AbortSignal {
        return (this.controller ??= new AbortController()).signal;
    }

    get aborted(): boolean {
        return this.controller?.signal.aborted ?? false;
    }

    check(): void {
        this.controller?.signal.throwIfAborted();
    }

    wait<T>(promise: PromiseLike<T> | T): Promise<T> {
        return untilAborted(promise, this.controller?.signal);
    }

    async sleep(ms: number): Promise<void> {
        const signal = this.controller?.signal;
        await timers.sleep(ms, { signal }).catch(() => signal?.throwIfAborted());
    }

    dispose(): void {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.detach?.();
    }
}
