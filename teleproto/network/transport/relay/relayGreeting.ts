import { base64url } from "../../../extensions/base64url";
import { Buffer } from "../../../platform";
import { FrameType, readFrames, writeFrame } from "./frames";
import type { RelayOptions } from "./relayOptions";
import type { RelayAnswer, RelayRequests } from "./RelayRequests";

const VERSION = 1;
const MAX_WELCOME = 64;
const MIN_BATCH = 64;
const MAX_BATCH = 2 * 1024 * 1024;
const MODES = ["https", "https-lanes", "websocket", "websocket-lanes"] as const;

export interface RelayTerms {
    readonly mode: (typeof MODES)[number];
    readonly batchLimit: number;
    readonly token: string;
}

function readToken(value?: string | null): string {
    if (!value || value.length !== 43 || base64url(Buffer.from(value, "base64")) !== value) throw new Error("Invalid WEB proxy token");
    return value;
}

function readPage({ status, body }: RelayAnswer) {
    if (status !== 200) throw new Error("WEB proxy bootstrap rejected");
    const html = body.toString("utf8");
    const bootstrap = readToken(/\bbootstrap\s*=\s*"([A-Za-z0-9_-]+)"/.exec(html)?.[1]);
    const [, name] = /\bcarrierMode\s*=\s*"([a-z-]+)"/.exec(html) ?? [];
    const mode = MODES.find((known) => known === name);
    const batchLimit = Number(/\bbatchLimit\s*=\s*(\d+)/.exec(html)?.[1]);
    if (!mode || !(batchLimit >= MIN_BATCH && batchLimit <= MAX_BATCH)) throw new Error("Unsupported WEB proxy bootstrap format");
    return { bootstrap, mode, batchLimit };
}

function checkWelcome({ headers, body }: RelayAnswer, mode: RelayTerms["mode"]) {
    if (headers.get("X-Carrier-Mode") !== mode) throw new Error("WEB proxy carrier mismatch");
    const [{ type, id, payload }, ...others] = readFrames(body);
    const isWelcome = type === FrameType.Welcome && !id && !payload.length && !others.length;
    if (!isWelcome || headers.get("X-Down-Cursor") !== "0") throw new Error("Invalid WEB proxy welcome");
}

export async function greetRelay(requests: RelayRequests, { capability }: RelayOptions, signal: AbortSignal): Promise<RelayTerms> {
    const { bootstrap, mode, batchLimit } = readPage(await requests.send(`?bridge=${capability}`, { method: "GET", signal }));
    const hello = writeFrame(FrameType.Hello, 0, Buffer.from([VERSION]));
    const answer = await requests.send("api/v1/session", { bearer: bootstrap, body: hello, limit: MAX_WELCOME, signal });
    if (answer.status !== 200) throw new Error("WEB proxy session rejected");
    const token = readToken(answer.headers.get("X-Session-Token"));
    try {
        checkWelcome(answer, mode);
    } catch (error) {
        await requests.endSession(token);
        throw error;
    }
    return { mode, batchLimit, token };
}
