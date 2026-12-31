import type { AuthKey } from "../../../crypto/AuthKey";
import { SaltPool, type SaltHome } from "../../mtproto/clock/SaltPool";
import { PacketCipher } from "../../mtproto/packet/PacketCipher";

const HEADER_GRACE_MS = 3_000;

export interface KeyHome extends SaltHome {
    readonly authKey: AuthKey;
    readonly authorized: boolean;
}

export class WorkingKey {
    readonly cipher: PacketCipher;
    readonly salts: SaltPool;
    private headerUntil = Infinity;

    constructor(readonly home: KeyHome) {
        this.cipher = new PacketCipher(home.authKey);
        this.salts = new SaltPool(home);
    }

    needsHeader(now: number): boolean {
        return now < this.headerUntil;
    }

    answered(now: number) {
        if (this.headerUntil === Infinity && this.home.authorized) this.headerUntil = now + HEADER_GRACE_MS;
    }

    introduced() {
        this.headerUntil = -Infinity;
    }

    introduceAgain() {
        this.headerUntil = Infinity;
    }
}
