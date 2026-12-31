export { onWakeUp } from "./sleepWatch";

const MAX_POLLED_MS = 2;
const LONGEST_MS = 2 ** 31 - 1;
const ROUNDING_MS = 1e-3;

export interface SleepOptions {
    signal?: AbortSignal;
    ref?: boolean;
}

function abortError(signal: AbortSignal): Error {
    return Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR", cause: signal.reason });
}

export function sleep(ms: number, options: SleepOptions = {}): Promise<void> {
    const { signal, ref = true } = options;
    if (signal?.aborted) return Promise.reject(abortError(signal));
    return new Promise((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(abortError(signal!));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve();
        }, ms);
        if (!ref) (timer as { unref?: () => void }).unref?.();
        signal?.addEventListener("abort", abort, { once: true });
    });
}

export function afterThisTick(callback: () => void) {
    const { process } = globalThis as { process?: { nextTick?: (callback: () => void) => void } };
    if (process?.nextTick) process.nextTick(callback);
    else immediate(callback);
}

export function immediate(callback: () => void): () => void {
    if (typeof setImmediate === "function") {
        const handle = setImmediate(callback);
        return () => clearImmediate(handle);
    }
    if (typeof MessageChannel === "undefined") return after(0, callback);
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
        port1.close();
        callback();
    };
    port2.postMessage(undefined);
    return () => port1.close();
}

export function after(ms: number, callback: () => void, ref = true): () => void {
    if (ms <= MAX_POLLED_MS && isHidden()) return poll(performance.now() + ms, callback);
    const timer = setTimeout(callback, Math.ceil(ms - ROUNDING_MS));
    if (!ref) (timer as { unref?: () => void }).unref?.();
    return () => clearTimeout(timer);
}

export function at(time: number, callback: () => void, ref = false): () => void {
    const ms = time - performance.now();
    if (ms <= 0) return immediate(callback);
    let cancel = after(Math.min(ms, LONGEST_MS), () => (cancel = at(time, callback, ref)), ref);
    return () => cancel();
}

export function isHidden(): boolean {
    return typeof document !== "undefined" && document.hidden;
}

function poll(due: number, callback: () => void): () => void {
    let cancel = immediate(function check() {
        if (performance.now() < due) cancel = immediate(check);
        else callback();
    });
    return () => cancel();
}
