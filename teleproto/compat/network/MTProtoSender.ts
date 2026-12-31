import bigInt from "big-integer";
import type { TelegramClient } from "../../client/TelegramClient";
import type { AuthKey } from "../../crypto/AuthKey";
import { DcState } from "../../network/dc/pool/DcState";
import { MTProtoSession } from "../../network/session/MTProtoSession";
import type { SessionOptions as CurrentOptions } from "../../network/session/SessionOptions";
import type { RequestState as CurrentRequest } from "../../network/session/requests/RequestState";
import type { UpdateConnectionState } from "../../network/session/UpdateConnectionState";
import type { Api } from "../../tl";
import type { ConnectThrottle } from "./ConnectThrottle";
import { PendingRequests } from "./PendingRequests";
import type { RequestState } from "./RequestState";
import { SessionState } from "./SessionState";

export type { LifecycleEvent, SenderLifecycle } from "../../network/session/SessionOptions";
export type { ConnectionBreakReason } from "../../network/session/SessionStopped";

export interface SenderTempBinding {
    permAuthKey: AuthKey;
    dcParam: number;
    expiresIn: number;
    onFailed: (error: unknown) => void;
}

export interface SessionOptions extends CurrentOptions {
    dcenter?: DcState;
    tempBinding?: SenderTempBinding;
    throttle?: ConnectThrottle;
    updateCallback?(client: TelegramClient, update: UpdateConnectionState | Api.TypeUpdates): void;
}

function dataCenterOf(authKey: AuthKey | undefined, { dcId, dcenter, tempBinding }: SessionOptions): DcState {
    const permanent = tempBinding?.permAuthKey ?? authKey;
    if (!dcenter) return new DcState(dcId, permanent);
    if (permanent?.getKey() && !dcenter.authKey.getKey()) giveKey(dcenter, permanent);
    const isKeyOfCenter = !permanent || permanent === dcenter.authKey || permanent.equals(dcenter.authKey);
    return isKeyOfCenter ? dcenter : new DcState(dcId, permanent);
}

function giveKey(dcenter: DcState, authKey: AuthKey) {
    void dcenter.authKey.setKey(authKey);
    dcenter.authorized = true;
}

function onItsWay(state: CurrentRequest): RequestState {
    const { msgId, envelope, at, fate } = state.sending!;
    return Object.create(state, {
        msgId: { value: bigInt(msgId) },
        containerId: { value: envelope.containerId && bigInt(envelope.containerId) },
        sentAt: { value: Date.now() - performance.now() + at },
        acknowledged: { value: fate === "received" },
    });
}

/** A session with the constructor and the members of version 1.237. */
export class MTProtoSender extends MTProtoSession {
    readonly state: SessionState;

    constructor(authKey: AuthKey | undefined, options: SessionOptions) {
        const { throttle, tempBinding, limits = throttle?.limits, prefersTemporaryKeys = !!tempBinding } = options;
        super(dataCenterOf(authKey, options), { ...options, limits, prefersTemporaryKeys });
        this.state = new SessionState(undefined, options.logger, options.securityChecks, this.parts.state, this.parts.dc);
    }

    get pending(): PendingRequests {
        const pending = new PendingRequests();
        for (const state of this.parts.book.onTheirWay) pending.add(onItsWay(state));
        return pending;
    }

    get isConnecting(): boolean {
        return this.lifecycle === "connecting";
    }

    get isReconnecting(): boolean {
        return this.lifecycle === "reconnecting";
    }

    get _disconnected(): boolean {
        return this.lifecycle !== "connected";
    }

    get hasPendingWork(): boolean {
        return this.parts.book.size > 0;
    }

    get lastReadAt(): number {
        return this.parts.events.lastReadAt;
    }

    get _needsInitConnection(): boolean {
        return this.parts.state.key?.needsHeader(performance.now()) ?? true;
    }

    set _needsInitConnection(isNeeded: boolean) {
        if (isNeeded) this.requireInit();
        else this.parts.state.key?.introduced();
    }

    get _updateCallback(): SessionOptions["updateCallback"] {
        return this.parts.events.updateCallback;
    }

    set _updateCallback(callback: SessionOptions["updateCallback"]) {
        this.parts.events.updateCallback = callback;
    }

    requireInit() {
        this.parts.state.key?.introduceAgain();
    }

    setSalt(salt: bigInt.BigInteger) {
        this.state.salt = salt;
    }

    override cancelRequest(state: CurrentRequest, reason: unknown) {
        super.cancelRequest(state, reason);
        (state as RequestState).finished?.resolve();
    }
}

export { MTProtoSender as Session };
