import { untilAborted } from "../../../extensions/untilAborted";
import type { Route } from "../../session/connecting/Route";
import type { MTProtoSession } from "../../session/MTProtoSession";
import type { RequestState } from "../../session/requests/RequestState";
import type { SessionLease } from "./PoolClient";

export type SenderSlotState = "idle" | "connecting" | "ready" | "dead";

export type SenderSlotDeathReason = "auth-broken" | "disconnected" | "manual" | "pool-closed";

export interface SenderSlotOptions<S extends MTProtoSession = MTProtoSession> {
    readonly dcId: number;
    readonly session: S;
    readonly route: Route;
    prepare(): Promise<void>;
}

export class SlotRemovedError extends Error {
    constructor(readonly reason: SenderSlotDeathReason) {
        super(`sender slot removed: ${reason}`);
        this.name = "SlotRemovedError";
    }
}

export class SessionSlot<S extends MTProtoSession = MTProtoSession> {
    readonly dcId: number;
    readonly sender: S;
    private users = 0;
    private dead?: SenderSlotDeathReason;
    private preparing?: Promise<void>;
    private readonly life = new AbortController();
    private readonly deathListeners = new Set<(reason: SenderSlotDeathReason) => void>();

    constructor(private readonly options: SenderSlotOptions<S>) {
        this.dcId = options.dcId;
        this.sender = options.session;
    }

    get state(): SenderSlotState {
        if (this.dead) return "dead";
        const { lifecycle } = this.sender;
        if (lifecycle === "connected") return "ready";
        return lifecycle === "connecting" || lifecycle === "reconnecting" ? "connecting" : "idle";
    }

    get load(): number {
        return this.users;
    }

    enter() {
        this.users++;
    }

    leave() {
        if (this.users > 0) this.users--;
    }

    lease(): SessionLease<S> {
        let release = () => {
            release = () => {};
            this.leave();
        };
        this.enter();
        return { sender: this.sender, release: () => release() };
    }

    async ensureConnected(): Promise<S> {
        await this.prepare();
        try {
            await this.connect();
        } catch (error) {
            this.life.signal.throwIfAborted();
            throw error;
        }
        return this.sender;
    }

    addStateToQueue(state: RequestState) {
        this.enter();
        state.promise.catch(() => {}).finally(() => this.leave());
        this.prepare()
            .then(() => {
                if (state.cancelled) return;
                this.open();
                this.sender.addStateToQueue(state);
            })
            .catch((error) => state.reject(error));
    }

    cancelRequest(state: RequestState, reason: unknown) {
        this.sender.cancelRequest(state, reason);
    }

    open() {
        this.connect().catch(() => {});
    }

    renew() {
        if (this.users) this.sender.restartSession();
        else void this.sender.disconnect();
    }

    onDeath(listener: (reason: SenderSlotDeathReason) => void): () => void {
        if (this.dead) listener(this.dead);
        else this.deathListeners.add(listener);
        return () => this.deathListeners.delete(listener);
    }

    async markDead(reason: SenderSlotDeathReason, error?: Error): Promise<void> {
        if (this.dead) return;
        this.dead = reason;
        this.life.abort(error ?? new SlotRemovedError(reason));
        for (const listener of this.deathListeners) {
            try {
                listener(reason);
            } catch {}
        }
        this.deathListeners.clear();
        await this.sender.disconnect(error);
    }

    private connect(): Promise<boolean> {
        this.life.signal.throwIfAborted();
        return this.sender.connect(this.options.route);
    }

    private async prepare() {
        const { signal } = this.life;
        signal.throwIfAborted();
        this.preparing ??= this.options.prepare().finally(() => (this.preparing = undefined));
        await untilAborted(this.preparing, signal);
        signal.throwIfAborted();
    }
}
