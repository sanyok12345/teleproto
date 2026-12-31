import { timers } from "../../../platform";
import type { Api } from "../../../tl";
import { AttemptLimits } from "../../session/connecting/AttemptLimits";
import type { MTProtoSession } from "../../session/MTProtoSession";
import type { Rest, SessionPurpose } from "../../session/SessionOptions";
import { SessionReplacedError, type ConnectionBreakReason } from "../../session/SessionStopped";
import type { DcAddress } from "../addresses/builtInAddresses";
import { AuthorizationTransfer } from "../authorization/AuthorizationTransfer";
import { CdnKeys } from "../authorization/CdnKeys";
import { bareDcId, isDownloadDcId, isDownloadSmallDcId, isMediaDcId, type ShiftedDcId } from "../dcId";
import type { DcState } from "./DcState";
import type { PoolClient, SessionLease } from "./PoolClient";
import { SessionSlot, type SenderSlotDeathReason } from "./SessionSlot";

export type { SessionLease } from "./PoolClient";

const IDLE_MS = 300_000;
const STOPPED_IDLE_MS = 10_000;

export interface NetworkOptions {
    idleTimeoutMs?: number;
    sessionStartupDelayMs?: number;
}

function needsStart({ lifecycle }: MTProtoSession): boolean {
    return lifecycle === "disconnected" || lifecycle === "dead";
}

export class SessionPool<S extends MTProtoSession = MTProtoSession> {
    readonly logins: AuthorizationTransfer;
    readonly cdnKeys: CdnKeys;
    private readonly slots = new Map<ShiftedDcId, SessionSlot<S>>();
    private readonly limits = new Map<ShiftedDcId, AttemptLimits>();
    private readonly startedAt = new Map<ShiftedDcId, number>();
    private isClosed = false;

    constructor(
        private readonly client: PoolClient<S>,
        private readonly options: NetworkOptions
    ) {
        this.logins = new AuthorizationTransfer(client, (dcId) => (request) => this.askWithoutLogin(dcId, request));
        this.cdnKeys = new CdnKeys(client);
    }

    dcenter(dcId: number): DcState {
        return this.client._dcenters.get(dcId);
    }

    getSession(id: ShiftedDcId): SessionSlot<S> {
        if (this.isClosed) throw new Error("Network is closed");
        let slot = this.slots.get(id);
        if (!slot || slot.state === "dead") this.slots.set(id, (slot = this.createSlot(id)));
        return slot;
    }

    async lease(id: ShiftedDcId): Promise<SessionLease<S>> {
        const slot = this.getSession(id);
        const lease = slot.lease();
        try {
            await slot.ensureConnected();
            return lease;
        } catch (error) {
            lease.release();
            throw error;
        }
    }

    async askWithoutLogin<R extends Api.AnyRequest>(dcId: number, request: R, options?: Api.ApiCallOptions): Promise<R["__response"]> {
        const slot = this.getSession(dcId);
        const lease = slot.lease();
        try {
            slot.open();
            return await this.client.invokeWithSender(request, lease, options);
        } finally {
            lease.release();
        }
    }

    removeSession(id: ShiftedDcId, error?: Error) {
        void this.remove([id], "manual", error);
    }

    endSessionsAt(dcId: number, error: Error) {
        const ids = [...this.slots.keys()].filter((id) => bareDcId(id) === dcId);
        void this.remove(ids, "auth-broken", error);
    }

    renew() {
        for (const slot of this.slots.values()) slot.renew();
    }

    wake() {
        for (const { sender } of this.slots.values()) sender.wake();
    }

    async purge(): Promise<void> {
        this.cdnKeys.stop();
        this.limits.clear();
        await this.remove([...this.slots.keys()], "manual");
    }

    async close(): Promise<void> {
        this.isClosed = true;
        this.cdnKeys.stop();
        await this.remove([...this.slots.keys()], "pool-closed");
    }

    private async remove(ids: ShiftedDcId[], reason: SenderSlotDeathReason, error?: Error) {
        const slots = ids.map((id) => this.slots.get(id));
        for (const id of ids) this.slots.delete(id);
        await Promise.all(slots.map((slot) => slot?.markDead(reason, error)));
    }

    private createSlot(id: ShiftedDcId): SessionSlot<S> {
        const { client } = this;
        const dc = this.dcenter(bareDcId(id));
        const { dcId } = dc;
        const purpose = this.purposeOf(id);
        const isForFiles = purpose === "download" || purpose === "upload";
        const isMedia = purpose === "download";
        let ownAddress: DcAddress | undefined;
        const session = client._makeSession(dc, {
            purpose,
            limits: this.limitsAt(id),
            prefersTemporaryKeys: isForFiles && client._usePfs(),
            rest: () => this.rest,
            onConnectionBreak: (_dcId, reason) => this.sessionEnded(dc, reason),
        });
        const prepare = async () => {
            if (purpose === "content") this.cdnKeys.prepare(dc);
            else if (needsStart(session)) ownAddress = await client._ownAddress(dcId, isMedia);
            await this.logins.ensure(dc);
            if (needsStart(session)) await this.pauseBeforeStart(id);
        };
        return new SessionSlot({ dcId, session, route: client._route(dcId, { isMedia, wanted: () => ownAddress }), prepare });
    }

    private purposeOf(id: ShiftedDcId): SessionPurpose {
        if (this.client._addresses.isCdn(bareDcId(id))) return "content";
        if (isDownloadDcId(id) || isDownloadSmallDcId(id)) return "download";
        return isMediaDcId(id) ? "upload" : "requests";
    }

    private limitsAt(id: ShiftedDcId): AttemptLimits {
        const limits = this.limits.get(id) ?? new AttemptLimits();
        this.limits.set(id, limits);
        return limits;
    }

    private get rest(): Rest | undefined {
        const { idleTimeoutMs } = this.options;
        const isEndless = idleTimeoutMs !== undefined && idleTimeoutMs <= 0;
        if (isEndless) return undefined;
        if (this.client._sender?.userDisconnected) return { afterMs: Math.min(idleTimeoutMs ?? Infinity, STOPPED_IDLE_MS), isExact: true };
        return { afterMs: idleTimeoutMs ?? IDLE_MS, isExact: idleTimeoutMs !== undefined };
    }

    private async pauseBeforeStart(id: ShiftedDcId) {
        const { sessionStartupDelayMs = 0 } = this.options;
        const pauseMs = (this.startedAt.get(id) ?? -Infinity) + sessionStartupDelayMs - performance.now();
        if (pauseMs > 0) await timers.sleep(pauseMs);
        this.startedAt.set(id, performance.now());
    }

    private sessionEnded(dc: DcState, reason?: ConnectionBreakReason) {
        if (reason !== "auth-broken" || dc.dcId === this.client.session.dcId) return;
        void this.logins.forget(dc);
        this.endSessionsAt(dc.dcId, new SessionReplacedError(`The login at dc ${dc.dcId} is renewed`));
    }
}
