import type bigInt from "big-integer";
import { toNativeBigInt } from "../../platform/bigInt";
import { ReceivedIds, type Registration } from "../../network/mtproto/clock/ReceivedIds";

export type RegisterResult = "success" | "duplicate" | "tooOld";

const RESULTS: Record<Registration, RegisterResult> = { new: "success", repeated: "duplicate", forgotten: "tooOld" };

/** Knows the last message IDs, with the methods of version 1.237. */
export class ReceivedIdsManager {
    private readonly ids = new ReceivedIds();

    registerMsgId(msgId: bigInt.BigInteger): RegisterResult {
        return RESULTS[this.ids.register(toNativeBigInt(msgId))];
    }

    has(msgId: bigInt.BigInteger): boolean {
        return this.ids.has(toNativeBigInt(msgId));
    }

    shrink() {}

    clear() {
        this.ids.clear();
    }
}
