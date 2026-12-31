import { AuthKey } from "../../../crypto/AuthKey";
import type { FindServerKey } from "../../../crypto/RSA";
import type { FutureSalt } from "../../mtproto/clock/SaltPool";
import { AttemptLimits } from "../../session/connecting/AttemptLimits";
import type { DataCenter } from "../../session/DataCenter";

export class DcState implements DataCenter {
    readonly limits = new AttemptLimits();
    authorized: boolean;
    hasHighLimits?: boolean;
    findServerKey?: FindServerKey;
    private known: readonly FutureSalt[] = [];
    private importing?: Promise<void>;

    constructor(
        readonly dcId: number,
        readonly authKey: AuthKey = new AuthKey(),
        private readonly onSalts?: (dc: DcState) => void
    ) {
        this.authorized = !!authKey.getKey();
    }

    get salts(): readonly FutureSalt[] {
        return this.known;
    }

    set salts(salts: readonly FutureSalt[]) {
        this.known = salts;
        this.onSalts?.(this);
    }

    recallSalts(salts: readonly FutureSalt[]) {
        this.known = salts;
    }

    async restore(stored: AuthKey) {
        if (stored.equals(this.authKey)) return;
        await this.authKey.setKey(stored);
        this.salts = [];
        this.authorized = true;
    }

    unauthorize() {
        this.authorized = false;
    }

    authorize(importLogin: () => Promise<void>): Promise<void> {
        if (this.authorized) return Promise.resolve();
        this.importing ??= importLogin()
            .then(() => void (this.authorized = true))
            .finally(() => (this.importing = undefined));
        return this.importing;
    }
}

export class DcStateRegistry {
    private readonly states = new Map<number, DcState>();

    constructor(
        private readonly storedKey?: (dcId: number) => AuthKey | undefined,
        private readonly onSalts?: (dc: DcState) => void,
        private readonly hasHighLimits?: () => boolean | undefined
    ) {}

    get(dcId: number, seedKey?: AuthKey): DcState {
        let state = this.states.get(dcId);
        if (!state) this.states.set(dcId, (state = this.make(dcId, seedKey ?? this.storedKey?.(dcId), this.onSalts)));
        state.hasHighLimits ??= this.hasHighLimits?.();
        return state;
    }

    values(): Iterable<DcState> {
        return this.states.values();
    }

    async restoreKeys() {
        for (const state of this.states.values()) {
            const stored = this.storedKey?.(state.dcId);
            if (stored?.getKey()) await state.restore(stored);
        }
    }

    clear() {
        this.states.clear();
    }

    protected make(dcId: number, authKey?: AuthKey, onSalts?: (dc: DcState) => void): DcState {
        return new DcState(dcId, authKey, onSalts);
    }
}
