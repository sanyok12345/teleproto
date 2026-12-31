import type { AuthKey } from "../../crypto/AuthKey";
import type { Api } from "../../tl";
import type { LifecycleEvent, SenderLifecycle, SessionOptions } from "./SessionOptions";
import type { SessionStopped } from "./SessionStopped";
import { UpdateConnectionState } from "./UpdateConnectionState";

type Call = () => unknown;

export class SessionEvents {
    status: SenderLifecycle = "disconnected";
    lastReadAt = 0;
    updateCallback?: SessionOptions["updateCallback"];
    private readonly waiting: Call[] = [];
    private isCalling = false;
    private isOver = false;
    private saved: Promise<unknown> = Promise.resolve();

    constructor(private readonly options: SessionOptions) {
        this.updateCallback = options.updateCallback;
    }

    connecting(status: "connecting" | "reconnecting") {
        if (this.status === status) return;
        this.status = status;
        this.isOver = false;
        this.tell(this.lifecycle(status));
    }

    connected() {
        this.status = "connected";
        this.tell(this.lifecycle("connect"), this.state(UpdateConnectionState.connected));
    }

    returned() {
        this.tell(() => this.options.autoReconnectCallback?.());
    }

    disconnected() {
        this.tell(...this.disconnection());
    }

    broken() {
        this.tell(this.state(UpdateConnectionState.broken));
    }

    ended(end?: SessionStopped) {
        const { isMainSender, onConnectionBreak, dcId } = this.options;
        const last = end || this.status === "dead" ? [] : this.disconnection();
        if (end?.isBroken) last.push(this.state(UpdateConnectionState.broken));
        if (end && !isMainSender) last.push(() => onConnectionBreak?.(dcId, end.reason));
        this.status = "dead";
        this.isOver = true;
        this.makeCalls(last);
    }

    packetArrived() {
        this.lastReadAt = Date.now();
    }

    update(update: Api.TypeUpdates) {
        this.tell(() => this.updateCallback?.(this.options.client, update));
    }

    unreadable(error: Error) {
        this.options.logger.warn(`Skipping a message of dc ${this.options.dcId} that cannot be read: ${error}`);
        this.tell(() => this.options.onUnreadable?.(error));
    }

    temporaryKeyBound(key: AuthKey, wasLoginRefused: boolean) {
        this.tell(() => this.options.onTemporaryKey?.(key, wasLoginRefused));
    }

    async attemptFailed(error: Error, isFirst: boolean) {
        const { client, onAttemptFailed } = this.options;
        if (isFirst) this.tell(this.state(UpdateConnectionState.disconnected));
        try {
            await (onAttemptFailed ? onAttemptFailed(error) : client._errorHandler?.(error));
        } catch (fault) {
            this.failed("A callback of the program failed", fault);
        }
    }

    async keyChanged(authKey: AuthKey | undefined) {
        const { authKeyCallback, dcId } = this.options;
        const saving = this.saved.then(() => authKeyCallback?.(authKey, dcId));
        this.saved = saving.catch(() => {});
        await saving;
    }

    failed(what: string, fault: unknown) {
        this.report(what, fault).catch(() => {});
    }

    private async report(what: string, fault: unknown) {
        const { logger, client, dcId } = this.options;
        logger.error(`${what} (dc ${dcId})`, fault);
        await client._errorHandler?.(fault as Error);
    }

    private disconnection(): Call[] {
        return [this.lifecycle("disconnect"), this.state(UpdateConnectionState.disconnected)];
    }

    private lifecycle(event: LifecycleEvent): Call {
        return () => this.options.lifecycleCallback?.(event);
    }

    private state(state: number): Call {
        return () => this.updateCallback?.(this.options.client, new UpdateConnectionState(state));
    }

    private tell(...calls: Call[]) {
        if (!this.isOver) this.makeCalls(calls);
    }

    private makeCalls(calls: Call[]) {
        this.waiting.push(...calls);
        if (this.isCalling) return;
        this.isCalling = true;
        for (let call = this.waiting.shift(); call; call = this.waiting.shift()) void this.guard(call);
        this.isCalling = false;
    }

    private async guard(call: Call) {
        try {
            await call();
        } catch (fault) {
            this.failed("A callback of the program failed", fault);
        }
    }
}
