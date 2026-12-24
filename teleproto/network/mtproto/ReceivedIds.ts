import { toNativeBigInt } from "../../platform/bigInt";
import type bigInt from "big-integer";

const ID_BUFFER_SIZE = 1000;

export type RegisterResult = "success" | "duplicate" | "tooOld";

export class ReceivedIdsManager {
    readonly #ids: bigint[] = [];
    #start = 0;

    registerMsgId(msgId: bigInt.BigInteger): RegisterResult {
        const id = toNativeBigInt(msgId);
        const idx = this.lowerBound(id);
        if (this.#ids[idx] === id) {
            return "duplicate";
        }
        if (this.#ids.length - this.#start >= ID_BUFFER_SIZE && id < this.#ids[this.#start]) {
            return "tooOld";
        }
        if (idx === this.#ids.length) this.#ids.push(id);
        else this.#ids.splice(idx, 0, id);
        return "success";
    }

    has(msgId: bigInt.BigInteger): boolean {
        const id = toNativeBigInt(msgId);
        const idx = this.lowerBound(id);
        return this.#ids[idx] === id;
    }

    shrink(): void {
        this.#start = Math.max(this.#start, this.#ids.length - ID_BUFFER_SIZE);
        if (this.#start < ID_BUFFER_SIZE) return;
        this.#ids.splice(0, this.#start);
        this.#start = 0;
    }

    clear(): void {
        this.#ids.length = 0;
        this.#start = 0;
    }

    private lowerBound(msgId: bigint): number {
        let lo = this.#start;
        let hi = this.#ids.length;
        if (hi > lo && this.#ids[hi - 1] < msgId) return hi;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (this.#ids[mid] < msgId) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }
}
