import { toNativeBigInt } from "../../platform/bigInt";
import type bigInt from "big-integer";
import type { RequestState } from "./RequestState";

/** The requests on their way, as version 1.237 offered them. */
export class PendingRequests {
    private readonly byId = new Map<bigint, RequestState>();

    get size() {
        return this.byId.size;
    }

    add(state: RequestState) {
        if (state.msgId) this.byId.set(toNativeBigInt(state.msgId), state);
    }

    get(msgId: bigInt.BigInteger) {
        return this.byId.get(toNativeBigInt(msgId));
    }

    take(msgId: bigInt.BigInteger) {
        const key = toNativeBigInt(msgId);
        const state = this.byId.get(key);
        this.byId.delete(key);
        return state;
    }

    takeMessage(msgId: bigInt.BigInteger): RequestState[] {
        const state = this.take(msgId);
        if (state) return [state];
        const inContainer: RequestState[] = [];
        const id = toNativeBigInt(msgId);
        for (const [key, pending] of this.byId) {
            if (pending.containerId && toNativeBigInt(pending.containerId) === id) {
                inContainer.push(pending);
                this.byId.delete(key);
            }
        }
        return inContainer;
    }

    delete(msgId: bigInt.BigInteger) {
        this.byId.delete(toNativeBigInt(msgId));
    }

    values(): RequestState[] {
        return [...this.byId.values()];
    }

    clear() {
        this.byId.clear();
    }
}
