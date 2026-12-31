import { Buffer, crypto, net } from "../../../platform";

const DEFAULT_CONNECT_TIMEOUT_MS = 45_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;
const DEFAULT_STREAMS = 64;
const MAX_STREAMS = 256;
const MAX_LIMIT = 2 ** 31 - 1;
const HEX = /^(?:[a-fA-F0-9]{2})+$/;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const PATH = /^[A-Za-z0-9][A-Za-z0-9_-]*(\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

type SocketEventHandler<T = unknown> = { handle(event: T): void }["handle"];

export interface WebProxyWebSocket {
    binaryType: string;
    readonly bufferedAmount: number;
    readonly protocol: string;
    send(data: Uint8Array): void;
    close(): void;
    onopen: SocketEventHandler | null;
    onmessage: SocketEventHandler<{ data: ArrayBuffer | string }> | null;
    onerror: SocketEventHandler | null;
    onclose: SocketEventHandler | null;
}

export interface WebProxyOptions {
    /** Relay hostname, optionally followed by a base path; HTTPS port 443 is used. */
    server: string;
    secret: string;
    /** Total relay startup deadline in milliseconds. Defaults to 45000. */
    connectTimeoutMs?: number;
    /** HTTP operation and retry deadline in milliseconds. Defaults to 90000. */
    requestTimeoutMs?: number;
    /** Connections that share the relay at once. Defaults to 64. */
    maxStreams?: number;
    /** Optional WebSocket constructor for websocket relay profiles on Node.js 18/20. */
    webSocket?: new (url: string, protocols: string | string[]) => WebProxyWebSocket;
}

export type RelayOptions = ReturnType<typeof readRelayOptions>;

export function base64url(data: Buffer): string {
    return data.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readServer(server: string): { host: string; path: string } {
    const input = server.trim().replace(/^https:\/\//i, "");
    const slash = input.indexOf("/");
    const name = (slash < 0 ? input : input.slice(0, slash)).replace(/\.$/, "");
    const path = slash < 0 ? "" : input.slice(slash + 1);
    const isPath = !path || (path.length <= 128 && PATH.test(path));
    if (!name || /[\s:@?#%\\]/.test(name) || !isPath) throw new Error("WEB proxy requires a hostname and optional canonical base path");
    const host = new URL(`https://${name}`).hostname;
    const isName = !net.isIP(host) && host.length <= 253 && host.includes(".") && host.split(".").every((label) => LABEL.test(label));
    if (!isName) throw new Error("WEB proxy requires a DNS hostname");
    return { host, path };
}

function decode(secret: string): Buffer {
    if (HEX.test(secret)) return Buffer.from(secret, "hex");
    const bytes = Buffer.from(secret, "base64");
    const canonical = secret.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    if (!BASE64.test(secret) || base64url(bytes) !== canonical) throw new Error("Invalid WEB proxy secret encoding");
    return bytes;
}

function readSecret(encoded: string): Buffer {
    const bytes = decode(encoded);
    const secret = bytes.length >= 17 && bytes[0] === 0x70 ? bytes.subarray(1) : bytes;
    if (secret.length === 16 || (secret.length === 17 && secret[0] === 0xdd)) return secret;
    throw new Error("WEB proxy requires a plain or dd secret; fake TLS secrets are unsupported");
}

function readLimit(value: number): number {
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_LIMIT) throw new Error("Invalid WEB proxy limit");
    return value;
}

export function readRelayOptions(options: WebProxyOptions) {
    const { host, path } = readServer(options.server);
    const secret = readSecret(options.secret);
    const maxStreams = readLimit(options.maxStreams ?? DEFAULT_STREAMS);
    if (maxStreams > MAX_STREAMS) throw new Error(`WEB proxy maxStreams cannot exceed ${MAX_STREAMS}`);
    const context = path ? `tdesktop-web-proxy-bridge-v2\n${host}\n${path}` : `tdesktop-web-proxy-bridge-v1\n${host}`;
    return {
        host,
        base: `https://${host}/${path && `${path}/`}`,
        secret: secret.toString("hex"),
        capability: base64url(crypto.hmac("sha256", secret, context)),
        connectTimeoutMs: readLimit(options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS),
        requestTimeoutMs: readLimit(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
        maxStreams,
        webSocket: options.webSocket,
    };
}
