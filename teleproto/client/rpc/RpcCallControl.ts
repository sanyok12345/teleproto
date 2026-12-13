import type { Api } from "../../tl";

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
        const signal = this.controller?.signal;
        if (!signal) return Promise.resolve(promise);
        return new Promise<T>((resolve, reject) => {
            const aborted = () => reject(signal.reason);
            if (signal.aborted) aborted();
            else signal.addEventListener("abort", aborted, { once: true });
            Promise.resolve(promise).then(
                (value) => {
                    signal.removeEventListener("abort", aborted);
                    resolve(value);
                },
                (error) => {
                    signal.removeEventListener("abort", aborted);
                    reject(error);
                }
            );
        });
    }

    async sleep(ms: number): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await this.wait(new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }));
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    dispose(): void {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.detach?.();
    }
}
