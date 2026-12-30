export class TransferAbort {
    private readonly controller = new AbortController();
    private readonly timer?: ReturnType<typeof setTimeout>;
    private readonly detach: () => void;

    constructor(signal?: AbortSignal, timeoutMs = 0) {
        if (signal?.aborted) this.abort();
        else signal?.addEventListener("abort", this.abort, { once: true });
        this.detach = () => signal?.removeEventListener("abort", this.abort);
        if (timeoutMs > 0) this.timer = setTimeout(this.abort, timeoutMs);
    }

    get signal(): AbortSignal {
        return this.controller.signal;
    }

    readonly abort = () => this.controller.abort();

    end() {
        this.abort();
        this.detach();
        clearTimeout(this.timer);
    }
}
