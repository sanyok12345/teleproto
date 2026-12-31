import type { MTProtoSender } from "../../compat/network/MTProtoSender";
import type { AuthKey } from "../../crypto/AuthKey";
import Deferred from "../../extensions/Deferred";
import { SessionReplacedError } from "../../network/session/SessionStopped";
import { Api } from "../../tl";
import { LAYER } from "../../tl/runtime/Registry";
import type { TelegramClient } from "../TelegramClient";
import { savedAddress, saveMainAddress } from "./savedSession";

const CANCELLED = "Connection attempt cancelled";

export interface Move {
    readonly dcId: number;
    readonly task: Promise<boolean>;
}

export class MainConnection {
    stops = 0;
    isStarting = false;
    isStarted = false;
    move?: Move;
    private task?: Promise<boolean>;
    private needed?: Deferred<void>;

    constructor(private readonly client: TelegramClient) {}

    connect(): Promise<boolean> {
        if (this.client._destroyed) return Promise.reject(new Error("Cannot connect a destroyed client"));
        this.need();
        if (this.task) return this.task;
        const task = this.open();
        this.task = task;
        const forget = () => void (this.task === task && (this.task = undefined));
        task.then(forget, forget);
        return task;
    }

    moveTo(dcId: number): Promise<boolean> {
        if (this.move?.dcId === dcId) return this.move.task;
        const task = this.reopenAt(dcId).finally(() => {
            if (this.move?.task === task) this.move = undefined;
        });
        this.move = { dcId, task };
        return task;
    }

    need() {
        this.needed?.resolve();
    }

    stop() {
        this.stops++;
        this.isStarted = false;
        this.task = undefined;
    }

    private async open(): Promise<boolean> {
        const { client, stops } = this;
        await client._initSession();
        if (client._destroyed) throw new Error("Cannot connect a destroyed client");
        if (stops !== this.stops) {
            if (this.task) return this.task;
            if (!client.connected) throw new Error(CANCELLED);
        }
        const isNew = !client.session.getAuthKey(client.session.dcId)?.getKey();
        if (isNew) client._premium ??= false;
        const sender = (client._sender ??= this.makeSession());
        const isOpen = sender.isConnected();
        if (isOpen && this.isStarted) {
            client._updateLoop.start();
            return false;
        }
        if (!isOpen) await this.openSession(sender);
        client._connectedDeferred.resolve();
        client.session.setAuthKey(sender.authKey);
        await this.start(isNew);
        client._connectionState.noticeTime();
        if (saveMainAddress(client)) await client.session.save();
        return true;
    }

    private async reopenAt(dcId: number): Promise<boolean> {
        const { client, stops } = this;
        client._log.info(`Reconnecting to new data center ${dcId}`);
        const { ipAddress, port } = await client.getDC(dcId);
        client.session.setDC(dcId, ipAddress, port);
        void this.saveMove(dcId);
        const previous = client._sender;
        client._sender = undefined;
        client._updateLoop.stop();
        await previous?.disconnect(new SessionReplacedError(`The account moves to dc ${dcId}`));
        if (stops !== this.stops && !this.task && !client.connected) throw new Error(CANCELLED);
        return client.connect();
    }

    private async saveMove(dcId: number) {
        try {
            await this.client.session.save();
        } catch (error) {
            this.client._log.warn(`Failed to save the move to dc ${dcId}: ${error}`);
        }
    }

    private makeSession(): MTProtoSender {
        const { client } = this;
        const dc = client._dcenters.get(client.session.dcId);
        client.session.setAuthKey(dc.authKey, dc.dcId);
        return client._makeSession(dc, {
            isMainSender: true,
            limits: dc.limits,
            onAttemptFailed: (error) => this.attemptFailed(error),
            onTemporaryKey: (key, wasRefused) => this.keyOpened(key, wasRefused),
            updateCallback: (_client, update) => client.updateManager.receive(update),
            autoReconnectCallback: () => client._handleReconnect(),
            lifecycleCallback: (event) => client._handleConnectionLifecycle(event),
        });
    }

    private async openSession(sender: MTProtoSender) {
        const { client } = this;
        const { dcId } = client.session;
        const opening = sender.connect(client._route(dcId, { saved: () => savedAddress(client) }));
        client._network.removeSession(dcId, new SessionReplacedError("The main session is back"));
        await opening;
        if (client._destroyed || sender.userDisconnected) throw new Error(CANCELLED);
        client._log.info(`Connected to dc ${dcId} with layer ${LAYER}`);
    }

    private async start(isNew: boolean) {
        const { client } = this;
        this.isStarting = true;
        try {
            const saving = client.session.save();
            client._updateLoop.start(!isNew);
            await Promise.all([saving, client._settings.start(isNew)]);
            this.isStarted = true;
        } catch (error) {
            client._updateLoop.stop();
            client.updateManager.stop();
            throw error;
        } finally {
            this.isStarting = false;
        }
    }

    private async attemptFailed(error: Error) {
        this.needed = new Deferred();
        await Promise.race([this.client._errorHandler?.(error), this.needed.promise]);
    }

    private keyOpened({ keyId }: AuthKey, wasRefused: boolean) {
        const { client } = this;
        if (wasRefused) client.updates._resumeAuthorization();
        const request = new Api.auth.DropTempAuthKeys({ exceptAuthKeys: [keyId!] });
        client.invoke(request).catch((error) => client._log.debug(`auth.dropTempAuthKeys failed: ${error}`));
    }
}
