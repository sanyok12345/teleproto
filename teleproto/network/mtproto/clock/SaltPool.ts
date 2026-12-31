import { generateRandomLong } from "../../../Helpers";
import { toNativeBigInt } from "../../../platform/bigInt";

const VALIDITY_MARGIN_S = 60;
const LIFETIME_OF_A_BARE_SALT_S = 600;

export interface FutureSalt {
    readonly validSince: number;
    readonly validUntil: number;
    readonly salt: bigint;
}

export interface SaltHome {
    salts: readonly FutureSalt[];
}

export function bareSalt(salt: bigint, serverTime: number): FutureSalt {
    return { salt, validSince: serverTime, validUntil: serverTime + LIFETIME_OF_A_BARE_SALT_S };
}

export class SaltPool {
    private active: FutureSalt = { salt: toNativeBigInt(generateRandomLong(true)), validSince: 0, validUntil: 0 };
    private later: FutureSalt[] = [];

    constructor(private readonly home: SaltHome) {
        this.sort(home.salts);
    }

    current(serverTime: number): bigint {
        return this.at(serverTime).salt;
    }

    isValid(serverTime: number): boolean {
        return this.at(serverTime).validUntil > serverTime + VALIDITY_MARGIN_S;
    }

    needsMore(serverTime: number): boolean {
        return !this.isValid(serverTime) || !this.later.length;
    }

    replace(salt: bigint, serverTime: number) {
        this.active = bareSalt(salt, serverTime);
        this.later = [];
        this.home.salts = [this.active];
    }

    refill(salts: readonly FutureSalt[]) {
        if (!salts.length) return;
        this.sort(salts);
        this.home.salts = [this.active, ...this.later];
    }

    private sort(salts: readonly FutureSalt[]) {
        this.later = [...salts].sort((a, b) => a.validSince - b.validSince);
    }

    private at(serverTime: number): FutureSalt {
        while (this.later.length && this.later[0].validSince <= serverTime) this.active = this.later.shift()!;
        return this.active;
    }
}
