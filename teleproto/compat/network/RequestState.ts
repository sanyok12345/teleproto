import bigInt from "big-integer";
import Deferred from "../../extensions/Deferred";
import { RequestState as CurrentState, type OutgoingObject } from "../../network/session/requests/RequestState";
import type { Reader } from "../../tl/binary/Reader";

export { expectsAnswer } from "../../network/session/requests/requestParts";
export type { OutgoingObject };

export function readResult(request: OutgoingObject, reader: Reader): unknown {
    return (request as unknown as { readResult(reader: Reader): unknown }).readResult(reader);
}

/** A request on its way through a session, with the members of version 1.237. */
export class RequestState<T = unknown> extends CurrentState<T> {
    forcedMsgId?: bigInt.BigInteger;
    initWrapped = false;
    readonly finished = new Deferred<void>();
    private packedAs?: { msgId?: bigInt.BigInteger; containerId?: bigInt.BigInteger };

    get after(): RequestState | undefined {
        return this.follows[0] as RequestState | undefined;
    }

    set after(state: RequestState | undefined) {
        this.follows = state ? [state] : [];
    }

    get msgId(): bigInt.BigInteger | undefined {
        return this.sending ? bigInt(this.sending.msgId) : this.packedAs?.msgId;
    }

    set msgId(msgId: bigInt.BigInteger | undefined) {
        this.packedAs = { ...this.packedAs, msgId };
    }

    get containerId(): bigInt.BigInteger | undefined {
        const containerId = this.sending?.envelope.containerId;
        return containerId ? bigInt(containerId) : this.packedAs?.containerId;
    }

    set containerId(containerId: bigInt.BigInteger | undefined) {
        this.packedAs = { ...this.packedAs, containerId };
    }

    get sentAt(): number | undefined {
        return this.sending && Date.now() - performance.now() + this.sending.at;
    }

    get acknowledged(): boolean {
        return this.sending?.fate === "received";
    }

    isReady(): Promise<void> {
        return this.after?.finished.promise ?? Promise.resolve();
    }
}
