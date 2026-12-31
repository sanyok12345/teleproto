import { Buffer, timers } from "../../../platform";

const MAX_ANSWER = 2 * 1024 * 1024;
const MAX_FAILURES = 5;
const FIRST_PAUSE_MS = 250;
const MAX_PAUSE_MS = 5_000;
const MAX_BUSY_MS = 30_000;
const UNKNOWN_BUSY_MS = 1_000;
const GOODBYE_MS = 2_000;
const BUSY = 503;

export interface RelayRequest {
    readonly method?: "GET" | "POST";
    readonly bearer?: string;
    readonly body?: Buffer;
    readonly headers?: Record<string, string>;
    readonly limit?: number;
    readonly signal: AbortSignal;
}

export interface RelayAnswer {
    readonly status: number;
    readonly headers: Headers;
    readonly body: Buffer;
}

async function readBody(response: Response, limit: number): Promise<Buffer> {
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
        chunks.push(part.value);
        size += part.value.length;
        if (size <= limit) continue;
        void reader!.cancel();
        throw new Error("WEB proxy response exceeds limit");
    }
    return Buffer.concat(chunks, size);
}

function busyPause(headers: Headers, usualMs: number): number {
    const asked = headers.get("Retry-After");
    if (!asked) return usualMs;
    const seconds = Number(asked);
    const pauseMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(asked) - Date.now();
    return Number.isFinite(pauseMs) ? pauseMs : UNKNOWN_BUSY_MS;
}

export class RelayRequests {
    constructor(
        private readonly base: string,
        private readonly timeoutMs: number
    ) {}

    async send(path: string, request: RelayRequest): Promise<RelayAnswer> {
        const endsAt = performance.now() + this.timeoutMs;
        let failures = 0;
        while (true) {
            request.signal.throwIfAborted();
            let pauseMs = Math.min(FIRST_PAUSE_MS * 2 ** failures, MAX_PAUSE_MS);
            try {
                const answer = await this.attempt(path, request, endsAt);
                if (answer.status !== BUSY) return answer;
                pauseMs = Math.min(Math.max(busyPause(answer.headers, pauseMs), FIRST_PAUSE_MS), MAX_BUSY_MS);
            } catch {
                if (++failures >= MAX_FAILURES) throw new Error("WEB proxy HTTP request failed");
            }
            if (performance.now() + pauseMs >= endsAt) throw new Error("WEB proxy HTTP retry deadline exceeded");
            await timers.sleep(pauseMs, { signal: request.signal });
        }
    }

    async endSession(bearer: string): Promise<void> {
        try {
            const headers = { Authorization: `Bearer ${bearer}` };
            const response = await this.fetch("api/v1/session", { method: "DELETE", headers, signal: AbortSignal.timeout(GOODBYE_MS) });
            await response.body?.cancel();
        } catch {}
    }

    private async attempt(path: string, request: RelayRequest, endsAt: number): Promise<RelayAnswer> {
        const { method = "POST", bearer, body, headers, limit = MAX_ANSWER, signal } = request;
        const attempt = new AbortController();
        const abort = () => attempt.abort();
        signal.addEventListener("abort", abort);
        const timer = setTimeout(abort, Math.max(1, endsAt - performance.now()));
        try {
            const response = await this.fetch(path, {
                method,
                body: body && new Uint8Array(body),
                headers: { ...headers, ...(bearer && { Authorization: `Bearer ${bearer}` }), ...(body && { "Content-Type": "application/octet-stream" }) },
                signal: attempt.signal,
            });
            const isBusy = response.status === BUSY;
            if (isBusy) await response.body?.cancel();
            return { status: response.status, headers: response.headers, body: isBusy ? Buffer.alloc(0) : await readBody(response, limit) };
        } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
        }
    }

    private fetch(path: string, init: RequestInit): Promise<Response> {
        return fetch(this.base + path, { redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", ...init });
    }
}
