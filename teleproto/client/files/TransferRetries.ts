import { SlotRemovedError } from "../../network/dc/pool/SessionSlot";

const MAX_FLOOD_WAIT_S = 14 * 24 * 3600;
const MAX_BACKOFF_S = 60;
const MAX_LOST_SESSIONS = 5;
const AUTH_LOST_ERRORS = new Set(["AUTH_KEY_UNREGISTERED", "SESSION_REVOKED", "SESSION_EXPIRED", "AUTH_KEY_INVALID"]);

export interface TransferError {
    code?: number;
    seconds?: number;
    errorMessage?: string;
}

export function isWrongAddress(error: TransferError): boolean {
    return error.errorMessage === "MTPROTO_CLUSTER_INVALID";
}

export function isSpeedLimit(error: TransferError): boolean {
    return /^FLOOD_PREMIUM_WAIT_/.test(error.errorMessage ?? "");
}

function isLostSession(error: TransferError): boolean {
    return error instanceof SlotRemovedError || AUTH_LOST_ERRORS.has(error.errorMessage ?? "");
}

function isServerTrouble({ code, errorMessage }: TransferError): boolean {
    if (errorMessage === "WORKER_BUSY_TOO_LONG_RETRY" || errorMessage === "FLOOD_SKIP_FAILED_WAIT") return true;
    return typeof code === "number" && (code >= 500 || code < 0);
}

function floodSeconds({ seconds, errorMessage = "" }: TransferError): number | undefined {
    if (!/^FLOOD_(?:PREMIUM_|TEST_PHONE_)?WAIT_/.test(errorMessage)) return undefined;
    const asked = typeof seconds === "number" ? seconds : Number(errorMessage.split("_").pop());
    return Math.min(Math.max(Number.isFinite(asked) ? asked : 1, 1), MAX_FLOOD_WAIT_S);
}

export class TransferRetries {
    private waitedS = 0;
    private backoffS = 1;
    private lostSessions = 0;
    private refusedAt = 0;

    constructor(private readonly budgetS: number) {}

    pauseAfter(error: TransferError, answeredAt = 0): number | undefined {
        if (isLostSession(error) || isWrongAddress(error)) return ++this.lostSessions > MAX_LOST_SESSIONS ? undefined : 0;
        const flood = floodSeconds(error);
        if (flood !== undefined) {
            if (isSpeedLimit(error)) return flood;
            if (answeredAt > this.refusedAt) this.waitedS = 0;
            this.refusedAt = Date.now();
            this.backoffS = 1;
            return this.spend(flood);
        }
        if (!isServerTrouble(error)) return undefined;
        const backoff = this.backoffS;
        if (this.backoffS < MAX_BACKOFF_S) this.backoffS *= 2;
        return this.spend(backoff);
    }

    private spend(seconds: number): number | undefined {
        if (this.waitedS + seconds > this.budgetS) return undefined;
        this.waitedS += seconds;
        return seconds;
    }
}
