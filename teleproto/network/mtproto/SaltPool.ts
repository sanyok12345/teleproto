import bigInt = require("big-integer");
import type { AuthKey } from "../../crypto/AuthKey";
import type { Api } from "../../tl";

const VALIDITY_MARGIN_S = 60;
const REFILL_INTERVAL_MS = 60_000;

export type SavedSalt = [validSince: number, validUntil: number, salt: string];

export interface SavedSalts {
    keyId: string;
    salts: SavedSalt[];
}

function latestFirst([a]: SavedSalt, [b]: SavedSalt): number {
    return b - a;
}

export class SaltPool {
    private salts: SavedSalt[] = [];
    private keyId?: string;
    private checkedKeyId?: bigInt.BigInteger;
    private active?: SavedSalt;
    private activeSalt?: bigInt.BigInteger;
    private refilling = false;
    private refilledAt = 0;

    constructor(
        private readonly authKey?: AuthKey,
        private readonly onNews?: () => void
    ) {}

    current(serverNow: number): bigInt.BigInteger | undefined {
        this.dropForeign();
        const latest = this.salts.find((salt) => salt[0] <= serverNow);
        if (!latest || latest[1] <= serverNow + VALIDITY_MARGIN_S) return undefined;
        if (latest !== this.active) {
            this.active = latest;
            this.activeSalt = bigInt(latest[2]);
        }
        return this.activeSalt;
    }

    needsRefill(serverNow: number, now = Date.now()): boolean {
        if (this.refilling || now - this.refilledAt < REFILL_INTERVAL_MS) return false;
        const hasLater = this.salts.length > 0 && this.salts[0][0] > serverNow;
        return !hasLater || !this.current(serverNow);
    }

    beginRefill(now = Date.now()) {
        this.refilling = true;
        this.refilledAt = now;
    }

    endRefill(result?: Api.FutureSalts) {
        this.refilling = false;
        if (!result) return;
        const salts = result.salts.map(({ validSince, validUntil, salt }): SavedSalt => [validSince, validUntil, String(salt)]);
        this.restore({ keyId: String(this.authKey?.keyId), salts });
        this.onNews?.();
    }

    snapshot(serverNow: number): SavedSalts | undefined {
        this.dropForeign();
        const isOver = !this.salts.length || this.salts[0][1] <= serverNow + VALIDITY_MARGIN_S;
        return isOver ? undefined : { keyId: this.keyId!, salts: this.salts };
    }

    restore({ keyId, salts }: SavedSalts): void {
        this.keyId = keyId;
        this.checkedKeyId = undefined;
        this.salts = [...salts].sort(latestFirst);
    }

    get count() {
        return this.salts.length;
    }

    clear() {
        this.salts = [];
    }

    private dropForeign(): void {
        const keyId = this.authKey?.keyId;
        if (keyId === this.checkedKeyId) return;
        this.checkedKeyId = keyId;
        if (String(keyId) !== this.keyId) this.clear();
    }
}
