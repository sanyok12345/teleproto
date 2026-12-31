import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import type { WebProxyWebSocket } from "../../../../teleproto/network/transport";

export const OPEN = 1;
export const DATA = 2;
export const CLOSE = 3;
export const WINDOW = 4;
export const PING = 5;
export const PONG = 6;
export const HELLO = 16;
export const WELCOME = 17;
export const BYE = 31;

const IDLE_ANSWER_MS = 20_000;

export type Mode = "https" | "https-lanes" | "websocket" | "websocket-lanes";

export interface Frame {
    type: number;
    id: number;
    payload: Buffer;
    lane: number;
}

type Reply = { status: number; headers?: Record<string, string>; body?: Buffer | string };

export const HANGS = Symbol("the relay never answers");

function pause(ms: number, signal: AbortSignal, onStart = (_wake: () => void) => {}): Promise<void> {
    return new Promise((resolve, reject) => {
        const end = (settle: () => void) => () => {
            clearTimeout(timer);
            settle();
        };
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", end(() => reject(new Error("aborted"))));
        onStart(end(resolve));
    });
}

export function frame(type: number, id: number, payload: Buffer | string = ""): Buffer {
    const body = Buffer.from(payload);
    const head = Buffer.alloc(8);
    head[0] = type;
    head.writeUIntBE(id, 1, 3);
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
}

export function u32(value: number): Buffer {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
}

function framesOf(data: Buffer, lane: number): Frame[] {
    const frames: Frame[] = [];
    for (let offset = 0; offset < data.length; ) {
        const size = data.readUInt32BE(offset + 4);
        const payload = data.subarray(offset + 8, offset + 8 + size);
        frames.push({ type: data[offset], id: data.readUIntBE(offset + 1, 3), payload, lane });
        offset += 8 + size;
    }
    return frames;
}

class Lane {
    readonly outgoing: Buffer[] = [];
    isClosed = false;
    private cursor = 0;
    private wake = () => {};

    say(batch: Buffer) {
        this.outgoing.push(batch);
        this.wake();
    }

    close() {
        this.isClosed = true;
        this.wake();
    }

    async next(cursor: string, signal: AbortSignal): Promise<Reply> {
        if (cursor !== String(this.cursor)) return { status: 409 };
        const isIdle = !this.outgoing.length && !this.isClosed;
        if (isIdle) await pause(IDLE_ANSWER_MS, signal, (wake) => (this.wake = wake));
        const body = this.outgoing.shift();
        const headers: Record<string, string> = { "X-Down-Cursor": String(body ? ++this.cursor : this.cursor) };
        if (!body && this.isClosed) headers["X-Lane-Closed"] = "1";
        return { status: body ? 200 : 204, headers, body };
    }
}

class RelayWebSocket implements WebProxyWebSocket {
    binaryType = "blob";
    bufferedAmount = 0;
    isClosed = false;
    onopen: WebProxyWebSocket["onopen"] = null;
    onmessage: WebProxyWebSocket["onmessage"] = null;
    onerror: WebProxyWebSocket["onerror"] = null;
    onclose: WebProxyWebSocket["onclose"] = null;
    protected relay!: LocalRelay;

    constructor(readonly url: string, readonly protocol: string) {}

    get lane(): number {
        return this.protocol.startsWith("tproxy-lane") ? Number(this.protocol.split(".")[2]) : 0;
    }

    send(data: Uint8Array) {
        if (this.isClosed) throw new Error("closed");
        this.relay.sends.push(data.length);
        this.relay.hear(Buffer.from(data), this.lane);
    }

    say(batch: Buffer) {
        this.onmessage?.({ data: new Uint8Array(batch).buffer });
    }

    close() {
        this.isClosed = true;
        this.onclose?.({});
    }
}

export class LocalRelay {
    readonly calls: string[] = [];
    readonly frames: Frame[] = [];
    readonly ups: { lane: string | null; sequence: string; bytes: number }[] = [];
    readonly sends: number[] = [];
    readonly sockets: RelayWebSocket[] = [];
    readonly WebSocket: new (url: string, protocols: string | string[]) => WebProxyWebSocket;
    batchLimit = 1048576;
    opensSockets = true;
    onFrame: (frame: Frame) => void = () => {};
    onCall: (name: string) => Reply | Error | typeof HANGS | undefined | void = () => {};
    private readonly lanes = new Map<number, Lane>();
    private readonly startedAt = Date.now();

    constructor(readonly mode: Mode = "https") {
        vi.stubGlobal("fetch", (url: string, options: RequestInit) => this.answer(new URL(url), options));
        const relay = this;
        this.WebSocket = class extends RelayWebSocket {
            protected relay = relay;
            constructor(url: string, protocols: string | string[]) {
                super(url, String(protocols));
                relay.sockets.push(this);
                queueMicrotask(() => relay.opensSockets && this.onopen?.({}));
            }
        };
    }

    get said(): string[] {
        return this.frames.map(({ type, id, payload }) => `${type}:${id}${payload.length ? `:${type === WINDOW ? payload.readUInt32BE() : payload.length}` : ""}`);
    }

    heardOn(id: number): Buffer {
        return Buffer.concat(this.frames.filter((frame) => frame.type === DATA && frame.id === id).map(({ payload }) => payload));
    }

    say(...frames: Buffer[]) {
        const id = this.hasLanes ? frames[0].readUIntBE(1, 3) : 0;
        const batch = Buffer.concat(frames);
        if (this.mode.startsWith("websocket")) this.socketOf(id)?.say(batch);
        else this.lane(id).say(batch);
    }

    socketOf(lane: number): RelayWebSocket | undefined {
        return this.sockets.find((socket) => socket.lane === lane && !socket.isClosed);
    }

    lane(id: number): Lane {
        const lane = this.lanes.get(id) ?? new Lane();
        this.lanes.set(id, lane);
        return lane;
    }

    hear(data: Buffer, lane: number) {
        for (const frame of framesOf(data, lane)) {
            this.frames.push(frame);
            this.onFrame(frame);
        }
    }

    private get hasLanes(): boolean {
        return this.mode.endsWith("-lanes");
    }

    private async answer({ pathname, search }: URL, { method, body, headers, signal }: RequestInit): Promise<Response> {
        const name = search ? "page" : pathname.split("/").at(-1)!;
        if (name !== "up" && name !== "down") this.calls.push(`${(Date.now() - this.startedAt) / 1000}: ${method} ${name}`);
        const own = this.onCall(name === "session" ? `${method} session` : name);
        if (own instanceof Error) throw own;
        if (own === HANGS) await pause(24 * 60 * 60_000, signal!);
        const reply = (own as Reply | undefined) ?? (await this.reply(name, method!, new Headers(headers), Buffer.from((body as Uint8Array) ?? []), signal!));
        const { status, headers: replyHeaders, body: replyBody } = reply;
        return new Response(status === 204 ? null : new Uint8Array(Buffer.from(replyBody ?? "")), { status, headers: replyHeaders });
    }

    private async reply(name: string, method: string, headers: Headers, body: Buffer, signal: AbortSignal): Promise<Reply> {
        const token = randomBytes(32).toString("base64url");
        if (method === "DELETE") return { status: 204 };
        if (name === "page") return { status: 200, body: `bootstrap = "${token}"; carrierMode = "${this.mode}"; batchLimit = ${this.batchLimit};` };
        const lane = headers.get("X-Lane-ID");
        if (name === "down") return this.lane(Number(lane)).next(headers.get("X-Down-Cursor")!, signal);
        this.hear(body, Number(lane));
        if (name === "session") {
            this.lanes.clear();
            return { status: 200, body: frame(WELCOME, 0), headers: { "X-Session-Token": token, "X-Carrier-Mode": this.mode, "X-Down-Cursor": "0" } };
        }
        const sequence = headers.get("X-Up-Seq")!;
        this.ups.push({ lane, sequence, bytes: body.length });
        return { status: 204, headers: { "X-Up-Ack": sequence } };
    }
}
