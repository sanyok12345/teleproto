import bigInt from "big-integer";
import type { AuthKey } from "../../crypto/AuthKey";
import { toNativeBigInt } from "../../platform/bigInt";
import { DcState, DcStateRegistry } from "../../network/dc/pool/DcState";
import { bareSalt } from "../../network/mtproto/clock/SaltPool";
import { ConnectThrottle } from "./ConnectThrottle";

/** What the sessions of a data center share, with the members of version 1.237. */
export class Dcenter extends DcState {
    readonly throttle = new ConnectThrottle(this.limits);
    readonly mediaThrottle = new ConnectThrottle();

    get salt(): bigInt.BigInteger {
        const now = Date.now() / 1000;
        const current = [...this.salts].reverse().find(({ validSince }) => validSince <= now);
        return bigInt(current?.salt ?? 0n);
    }

    set salt(salt: bigInt.BigInteger) {
        this.salts = [bareSalt(toNativeBigInt(salt), Date.now() / 1000)];
    }

    updateSalt(salt: bigInt.BigInteger | undefined) {
        if (salt && !salt.isZero()) this.salt = salt;
    }
}

export class DcenterRegistry extends DcStateRegistry {
    get(dcId: number, seedKey?: AuthKey): Dcenter {
        return super.get(dcId, seedKey) as Dcenter;
    }

    protected make(dcId: number, authKey?: AuthKey, onSalts?: (dc: DcState) => void): Dcenter {
        return new Dcenter(dcId, authKey, onSalts);
    }
}

export { Dcenter as DcState, DcenterRegistry as DcStateRegistry };
