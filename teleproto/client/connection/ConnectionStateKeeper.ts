import type { DcState } from "../../network/dc/pool/DcState";
import type { StoredConnectionState, StoredDcState } from "../../sessions/Session";
import type { TelegramBaseClient } from "../TelegramBaseClient";
import { readConnectionState, type ClockReading, type ConnectionState } from "./readConnectionState";

const SAVE_DELAY_MS = 50;
const TOLERANCE_S = 5;

function storedDc({ authKey, salts }: DcState, serverTime: number): StoredDcState | undefined {
    const valid = salts.filter(({ validUntil }) => validUntil > serverTime);
    if (!valid.length) return undefined;
    return { keyId: String(authKey.keyId), salts: valid.map(({ validSince, validUntil, salt }) => [validSince, validUntil, String(salt)]) };
}

export class ConnectionStateKeeper {
    private timer?: NodeJS.Timeout;
    private savedLeadS = 0;

    constructor(private readonly client: TelegramBaseClient) {}

    restore(): void {
        const { _dcenters, _serverClock } = this.client;
        const { clock, dcs } = this.read();
        if (clock && !_serverClock.isReliable) this.setClock(clock);
        for (const { dcId, keyId, salts } of dcs) {
            const dc = _dcenters.get(dcId);
            if (!dc.salts.length && String(dc.authKey.keyId) === keyId) dc.recallSalts(salts);
        }
    }

    noticeTime(): void {
        if (this.hasNewTime()) this.saveSoon();
    }

    saveSoon(): void {
        this.timer ??= setTimeout(() => void this.save(), SAVE_DELAY_MS);
        this.timer.unref?.();
    }

    async save(): Promise<void> {
        if (!this.timer && !this.hasNewTime()) return;
        clearTimeout(this.timer);
        this.timer = undefined;
        try {
            const state = this.snapshot();
            if (state) await this.client.session.setConnectionState?.(state);
        } catch (error) {
            this.client._log.warn(`Failed to save the connection state: ${error}`);
        }
    }

    private read(): ConnectionState {
        try {
            return readConnectionState(this.client.session.getConnectionState?.());
        } catch (error) {
            this.client._log.warn(`Failed to read the connection state: ${error}`);
            return { dcs: [] };
        }
    }

    private snapshot(): StoredConnectionState | undefined {
        const { session, _dcenters } = this.client;
        const clock = this.readClock();
        const known = [..._dcenters.values()].flatMap((dc) => {
            const stored = session.getAuthKey(dc.dcId)?.getKey() && storedDc(dc, clock.server);
            return stored ? [[dc.dcId, stored] as const] : [];
        });
        if (!known.length) return undefined;
        this.savedLeadS = clock.server - clock.local;
        return { clock, dcs: Object.fromEntries(known) };
    }

    private setClock({ server, local }: ClockReading): void {
        const passedS = Math.max(0, Date.now() / 1000 - local);
        this.client._serverClock.correct(server + passedS, performance.now());
        this.savedLeadS = this.leadS();
    }

    private readClock(): ClockReading {
        return { server: this.client._serverClock.at(performance.now()), local: Date.now() / 1000 };
    }

    private leadS(): number {
        const { server, local } = this.readClock();
        return server - local;
    }

    private hasNewTime(): boolean {
        return Math.abs(this.leadS() - this.savedLeadS) >= TOLERANCE_S;
    }
}
