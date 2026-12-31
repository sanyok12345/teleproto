import type { RPCError } from "../../../errors";
import { SessionReplacedError } from "../../../network/session/SessionStopped";
import { fixedPause, type Repeats } from "../../rpc/Repeats";

const MAX_LOST_SESSIONS = 5;

export type PartError = Error & Partial<Pick<RPCError, "code" | "errorMessage" | "isTemporary">>;

export function isWrongAddress({ errorMessage }: PartError): boolean {
    return errorMessage === "MTPROTO_CLUSTER_INVALID";
}

function isLoginUnknown({ errorMessage, isTemporary }: PartError): boolean {
    return errorMessage === "AUTH_KEY_UNREGISTERED" && !isTemporary;
}

export function isSpeedLimit({ errorMessage = "" }: PartError): boolean {
    return errorMessage.startsWith("FLOOD_PREMIUM_WAIT_");
}

export class PartRepeats {
    private lostSessions = 0;

    constructor(private readonly repeats: Repeats) {}

    pauseAfter(error: PartError, isCutOff: boolean): number | undefined {
        if (error instanceof SessionReplacedError) return 0;
        const needsOther = isCutOff || isWrongAddress(error) || isLoginUnknown(error);
        if (needsOther) return ++this.lostSessions > MAX_LOST_SESSIONS ? undefined : 0;
        if (isSpeedLimit(error)) return fixedPause(error);
        const { code = 0, isTemporary } = error;
        return this.repeats.pauseAfter(error, isTemporary || code > 500);
    }
}
