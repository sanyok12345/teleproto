import { toNativeBigInt } from "../../../platform/bigInt";
import { bareSalt } from "../../mtproto/clock/SaltPool";
import type { AuthKeyExchangeResult } from "../../mtproto/keyExchange/exchangeSteps";
import type { DataCenter } from "../DataCenter";
import type { SessionOptions } from "../SessionOptions";
import type { SessionState } from "../SessionState";
import { KeyTrust, type Verdict } from "./KeyTrust";
import { TemporaryKey } from "./TemporaryKey";
import { WorkingKey } from "./WorkingKey";

const RENEWAL_MARGIN_S = 3600;

export type KeyKind = "permanent" | "temporary";

type KeyUse = KeyKind | "proof";

export class SessionKeys {
    private use: KeyUse;
    private readonly preferred: KeyKind;
    private readonly isDisposable: boolean;
    private readonly trust: KeyTrust;

    constructor(
        private readonly dc: DataCenter,
        private readonly state: SessionState,
        { purpose, prefersTemporaryKeys, isMainSender }: Pick<SessionOptions, "purpose" | "prefersTemporaryKeys" | "isMainSender">
    ) {
        this.use = this.preferred = prefersTemporaryKeys ? "temporary" : "permanent";
        this.isDisposable = purpose === "content" || purpose === "logout";
        this.trust = new KeyTrust(dc.authKey, state.clock, isMainSender);
    }

    get isOpen(): boolean {
        return this.use === "permanent" || (this.use === "temporary" && !!this.state.temporary?.isBound);
    }

    get needsProof(): boolean {
        return this.use === "proof";
    }

    missing(now: number): KeyKind | undefined {
        if (!this.dc.authKey.getKey()) return "permanent";
        return this.use === "temporary" && this.secondsLeft(now) <= 0 ? "temporary" : undefined;
    }

    isAgeing(now: number): boolean {
        return this.use === "temporary" && this.secondsLeft(now) < RENEWAL_MARGIN_S;
    }

    activate(): WorkingKey {
        const { state, dc } = this;
        const home = this.use === "temporary" ? state.temporary! : dc;
        if (state.key?.home !== home) state.key = new WorkingKey(home);
        return state.key!;
    }

    async adopt(kind: KeyKind, { authKey, timeOffset, serverSalt, expiresAt }: AuthKeyExchangeResult, now: number) {
        const { state, dc } = this;
        state.clock.observe(Date.now() / 1000 + timeOffset, now);
        const salts = [bareSalt(toNativeBigInt(serverSalt), state.clock.at(now))];
        if (kind === "temporary") {
            state.temporary = new TemporaryKey(authKey, Math.floor(expiresAt!), salts);
            return;
        }
        state.key = undefined;
        dc.salts = salts;
        dc.authorized = false;
        await dc.authKey.setKey(authKey);
    }

    worked(now: number) {
        if (this.preferred === "permanent" && this.isOpen) this.trust.worked(now);
    }

    bound(now: number) {
        this.state.temporary!.isBound = true;
        this.trust.worked(now);
    }

    proven() {
        this.use = "temporary";
    }

    refused(): Verdict {
        if (this.dropTemporary()) return "kept";
        if (this.use === "proof" || this.isDisposable) return "gone";
        this.use = "temporary";
        return "kept";
    }

    bindingRefused(now: number): Verdict {
        const verdict = this.trust.judge(now);
        if (verdict !== "gone" || this.preferred === "permanent") return verdict;
        this.use = "proof";
        return "kept";
    }

    dropTemporary(): boolean {
        if (this.use !== "temporary") return false;
        this.state.temporary = undefined;
        return true;
    }

    giveUpLogin() {
        this.trust.giveUp();
    }

    startOver() {
        this.use = this.preferred;
        this.trust.giveUp();
    }

    async forget() {
        this.startOver();
        this.state.temporary = this.state.key = undefined;
        this.dc.salts = [];
        this.dc.authorized = false;
        await this.dc.authKey.setKey(undefined);
    }

    private secondsLeft(now: number): number {
        const { temporary, clock } = this.state;
        return temporary ? temporary.expiresAt - clock.at(now) : 0;
    }
}
