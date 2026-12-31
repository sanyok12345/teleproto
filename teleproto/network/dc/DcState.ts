import bigInt = require("big-integer");
import { AuthKey } from "../../crypto/AuthKey";
import type { ServerKeys } from "../../crypto/RSA";
import { SaltPool } from "../mtproto/SaltPool";
import { ServerClock } from "../mtproto/ServerClock";
import { ConnectThrottle } from "../session/ConnectThrottle";
import { readConnectionState, type ConnectionState } from "./readConnectionState";

export interface ConnectionMemory {
    read(): unknown;
    changed(): void;
}

export class DcState {
    readonly authKey: AuthKey;
    readonly salts: SaltPool;
    readonly throttle = new ConnectThrottle();
    readonly mediaThrottle = new ConnectThrottle();
    cdnKeys?: ServerKeys;
    salt = bigInt.zero;
    authorized: boolean;
    private importing?: Promise<void>;
    pfsFailed = false;

    constructor(
        readonly dcId: number,
        authKey?: AuthKey,
        readonly clock = new ServerClock(),
        onNewSalts?: () => void
    ) {
        this.authKey = authKey ?? new AuthKey();
        this.salts = new SaltPool(this.authKey, onNewSalts);
        this.authorized = !!this.authKey.getKey();
    }

    updateSalt(salt: bigInt.BigInteger | undefined) {
        if (salt && !salt.isZero()) this.salt = salt;
    }

    unauthorize() {
        this.authorized = false;
    }

    authorize(importAuthorization: () => Promise<void>): Promise<void> {
        if (this.authorized) return Promise.resolve();
        this.importing ??= importAuthorization()
            .then(() => {
                this.authorized = true;
            })
            .finally(() => {
                this.importing = undefined;
            });
        return this.importing;
    }
}

export class DcStateRegistry {
    readonly clock: ServerClock;
    private readonly states = new Map<number, DcState>();
    private readonly onNews = () => this.memory?.changed();

    constructor(private readonly memory?: ConnectionMemory) {
        this.clock = new ServerClock(this.onNews);
    }

    get(dcId: number, seedKey?: AuthKey): DcState {
        let state = this.states.get(dcId);
        if (!state) {
            state = new DcState(dcId, seedKey, this.clock, this.onNews);
            this.restore(state);
            this.states.set(dcId, state);
        }
        return state;
    }

    snapshot(isSaved: (dcId: number) => boolean): ConnectionState | undefined {
        const known = [...this.states.values()].flatMap(({ dcId, salts }) => {
            const saved = isSaved(dcId) ? salts.snapshot(this.clock.now()) : undefined;
            return saved ? [[dcId, saved] as const] : [];
        });
        if (!known.length) return undefined;
        const { dcs } = readConnectionState(this.memory?.read());
        return { clock: this.clock.snapshot(), dcs: { ...dcs, ...Object.fromEntries(known) } };
    }

    clear() {
        this.states.clear();
    }

    private restore({ dcId, salts }: DcState): void {
        const { clock, dcs } = readConnectionState(this.memory?.read());
        if (clock) this.clock.restore(clock);
        if (dcs[dcId]) salts.restore(dcs[dcId]);
    }
}
