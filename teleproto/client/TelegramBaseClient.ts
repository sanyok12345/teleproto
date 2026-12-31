import { DcAddressBook } from "../compat/network/DcAddressBook";
import { DcenterRegistry } from "../compat/network/Dcenter";
import type { MTProtoSender, SenderTempBinding } from "../compat/network/MTProtoSender";
import { SessionPool, type SessionLease } from "../compat/network/Network";
import { MarkdownParser } from "../compat/extensions/markdown";
import type { AuthKey } from "../crypto/AuthKey";
import type { EventBuilder } from "../events/common";
import Deferred from "../extensions/Deferred";
import { withTimeout } from "../extensions/withTimeout";
import type { Connection } from "../network/connection/Connection";
import { ObfuscatedConnection } from "../network/connection/Obfuscation";
import type { DcAddress } from "../network/dc/addresses/builtInAddresses";
import type { RouteOptions } from "../network/dc/addresses/DcRoute";
import type { DcState } from "../network/dc/pool/DcState";
import { ServerClock } from "../network/mtproto/clock/ServerClock";
import type { Route } from "../network/session/connecting/Route";
import type { SessionOptions } from "../network/session/SessionOptions";
import type { ConnectionBreakReason } from "../network/session/SessionStopped";
import { UpdateConnectionState } from "../network/session/UpdateConnectionState";
import type { Session } from "../sessions";
import type { Api } from "../tl";
import { ClientLifecycle } from "./connection/ClientLifecycle";
import { ConnectionStateKeeper } from "./connection/ConnectionStateKeeper";
import { MainConnection, type Move } from "./connection/MainConnection";
import { connectOwnSender, makeOwnSender } from "./connection/ownSenders";
import { keepKey, openSavedSession } from "./connection/savedSession";
import { createConnection, makeSession, ownAddress, routeTo } from "./connection/sessions";
import { FileTransfers } from "./files/FileTransfers";
import type { ParseInterface } from "./methods/messageParse";
import { anonymousInitConnection, initConnection } from "./options/initConnection";
import type { TelegramClientParams } from "./options/TelegramClientParams";
import { BusinessDcs } from "./rpc/BusinessDcs";
import { OnlineStatus } from "./rpc/OnlineStatus";
import { SendOrder } from "./rpc/SendOrder";
import { ServerSettings, type AppConfig } from "./ServerSettings";
import type { TelegramClient } from "./TelegramClient";
import type { ClientUpdates } from "./updates/ClientUpdates";
import { UpdateDispatcher } from "./updates/delivery/UpdateDispatcher";
import { updatesOf } from "./updates/state/updateKinds";
import { UpdateLoop } from "./updates/UpdateLoop";
import { UpdateManager } from "./updates/UpdateManager";

const LAST_SAVE_MS = 10_000;

export type { InitParamValue } from "./jsonValues";
export type { ProxyInterface, WebProxyType } from "./options/ProxyInterface";
export * from "./options/TelegramClientParams";
export {
    PROD_DC_IPV4,
    PROD_DC_IPV6,
    TEST_DC_IPV4,
    TEST_DC_IPV6,
    WEBSOCKET_DC_HOSTS,
    webSocketDcAddress,
} from "../network/dc/addresses/builtInAddresses";

export abstract class TelegramBaseClient<S extends Session = Session> extends ClientLifecycle<S> {
    /** @hidden */
    _config?: Api.Config;
    /** @hidden */
    _appConfig?: AppConfig;
    /** @hidden */
    readonly _settings: ServerSettings;
    /** @hidden */
    public _bot?: boolean;
    /** @hidden */
    public _premium?: boolean;
    /** @hidden */
    public _selfInputPeer?: Api.InputPeerUser;
    /** @hidden */
    readonly _onlineStatus = new OnlineStatus(this);
    /** @hidden */
    readonly _businessDcs = new BusinessDcs();
    /** @hidden */
    readonly _sendOrder = new SendOrder();

    /** @hidden */
    public _sender?: MTProtoSender;
    /** @hidden */
    readonly _mainConnection: MainConnection;
    /** @hidden */
    _connectedDeferred = new Deferred<void>();
    /** All MTProto sessions, keyed by ShiftedDcId. @hidden */
    public _network: SessionPool;
    /** @hidden */
    public _addresses: DcAddressBook;
    /** File-part scheduler shared by downloads and uploads. @hidden */
    public _files: FileTransfers;
    /**
     * Shared per-DC state (auth key + server salt).
     * Every sender of one DC reads/writes here so fresh sessions start with a
     * valid salt and share one auth key.
     * @hidden
     */
    public readonly _dcenters = new DcenterRegistry(
        (dcId) => this.session.getAuthKey(dcId),
        () => this._connectionState.saveSoon(),
        () => (this._config?.tmpSessions ?? 0) > 1 || this._premium
    );
    /** @hidden */
    readonly _serverClock = new ServerClock();
    /** @hidden */
    readonly _connectionState = new ConnectionStateKeeper(this);
    public _lastRequest?: number;
    /** @hidden */
    public _floodWaitedRequests: any = {};

    /** Centralised pts/qts/seq tracker and gap recovery driver. */
    public updateManager: UpdateManager;
    /** @hidden */
    _updateDispatcher: UpdateDispatcher;
    /** @hidden */
    _updateLoop: UpdateLoop;
    protected _updates?: ClientUpdates;
    /** @hidden */
    public _eventBuilders: [EventBuilder, CallableFunction][] = [];
    /** @hidden */
    public _ALBUMS = new Map<string, [ReturnType<typeof setTimeout>, Api.TypeUpdate[]]>();
    /** @hidden */
    public _parseMode?: ParseInterface = MarkdownParser;
    private _destroyTask?: Promise<void>;

    constructor(session: string | S, apiId: number, apiHash: string, clientParams: TelegramClientParams) {
        super(session, apiId, apiHash, clientParams);
        const client = this as unknown as TelegramClient;
        const { connection, proxied, webSocket } = this._transport;
        const downloadPool = clientParams?.downloadPool;
        this.updateManager = new UpdateManager(client);
        this._updateDispatcher = new UpdateDispatcher(client);
        this._updateLoop = new UpdateLoop(client);
        this._addresses = new DcAddressBook({
            testServers: this._testServers,
            webSocket: !!webSocket,
            proxied: !!proxied,
            ipv6: () => this._useIPV6,
            obfuscated: connection.prototype instanceof ObfuscatedConnection,
            accountId: () => this._selfInputPeer?.userId,
        });
        this._network = new SessionPool(client, downloadPool ?? {});
        this._files = new FileTransfers(client, downloadPool);
        this._settings = new ServerSettings(client);
        this._mainConnection = new MainConnection(client);
    }

    get connected() {
        return this._sender && this._sender.isConnected();
    }

    get disconnected() {
        return !this._sender || this._sender._disconnected;
    }

    async disconnect() {
        this._settings.stop();
        void this._connectionState.save();
        await this._disconnect();
        this._files.reset();
        await this._network.purge();
        await this._transport.release?.();
        this._teardownUpdateState();
        await this._finishSaving();
    }

    private async _finishSaving() {
        try {
            const saving = this.session.ensureSaved?.();
            if (saving) await withTimeout(saving, LAST_SAVE_MS, "the storage does not answer");
        } catch (error) {
            this._log.error(`The last changes of the session are not saved: ${error}`);
        }
    }

    /**
     * Disconnects all senders and removes all handlers
     * Disconnect is safer as it will not remove your event handlers
     */
    destroy(): Promise<void> {
        if (this._destroyTask) return this._destroyTask;
        this._destroyed = true;
        this._updateDispatcher.clear();
        return (this._destroyTask = this._destroy());
    }

    private async _destroy() {
        await this.disconnect();
        await this._network.close();
        this._connectedDeferred.resolve?.();
        this._eventBuilders = [];
        this._updates?._destroy();
        this._endLifecycle();
    }

    async _disconnect() {
        this._mainConnection.stop();
        this._updateLoop.stop();
        await this._sender?.disconnect();
    }

    /** @hidden */
    _teardownUpdateState() {
        for (const [timer] of this._ALBUMS.values()) clearTimeout(timer);
        this._ALBUMS.clear();
        this.updateManager.stop();
        for (const [builder] of this._eventBuilders) builder.resolved = false;
    }

    /** @hidden */
    async _authKeyCallback(authKey: AuthKey | undefined, dcId: number) {
        await keepKey(this, authKey, dcId);
    }

    async _initSession() {
        await openSavedSession(this);
    }

    /** @hidden */
    get _stops(): number {
        return this._mainConnection.stops;
    }

    /** @hidden */
    get _switching(): Move | undefined {
        return this._mainConnection.move;
    }

    /** @hidden */
    get _isStarting(): boolean {
        return this._mainConnection.isStarting;
    }

    /** @hidden */
    _needConnection(): void {
        this._mainConnection.need();
    }

    /**
     * Epoch ms of the last message received on the main session.
     * @hidden
     */
    get _lastReceivedAt(): number {
        return this._sender?.lastReadAt ?? 0;
    }

    /** @hidden */
    _createConnection(address: DcAddress, dcId = address.id): Connection {
        return createConnection(this, address, dcId);
    }

    /** @hidden */
    _route(dcId: number, options?: RouteOptions): Route {
        return routeTo(this, dcId, options);
    }

    /** @hidden */
    _ownAddress(dcId: number, isMedia = false): Promise<DcAddress | undefined> {
        return ownAddress(this, dcId, isMedia);
    }

    /** @hidden */
    _makeSession(dc: DcState, options: Partial<SessionOptions>): MTProtoSender {
        return makeSession(this, dc, options);
    }

    /** @hidden */
    _buildInitConnection(query: Api.AnyRequest, dcId = this.session.dcId): Api.InitConnection {
        if (this._addresses.isCdn(dcId)) return anonymousInitConnection(this._initRequest, query);
        return initConnection(this._initRequest, this.initParams, query);
    }

    /** @hidden */
    _usePfs(): boolean {
        return this._pfs || (this._config?.tmpSessions ?? 0) > 1;
    }

    /** @hidden */
    _isOnline(): boolean {
        return this._onlineStatus.isOnline;
    }

    /** @hidden */
    _receiveUpdate(update: Api.TypeUpdates | UpdateConnectionState) {
        if (!(update instanceof UpdateConnectionState)) this._businessDcs.learnFrom(updatesOf(update));
        this.updateManager.receive(update);
    }

    /** @hidden */
    _updateMissed() {
        if (this._bot) queueMicrotask(() => this._restartSessions());
        else this.updateManager.catchUpLater();
    }

    /** @hidden */
    _renewSessions(): Promise<void> {
        return this._settings.renewSessions();
    }

    /** @hidden */
    _restartSessions() {
        this._sender?.restartSession();
        this._network.renew();
    }

    /** @hidden */
    _setConfig(config: Api.Config) {
        this._settings.accept(config);
    }

    /** @hidden */
    _reloadConfig(): Promise<void> {
        return this._settings.reload();
    }

    /** @hidden */
    _getAppConfig(): Promise<AppConfig> {
        return this._settings.appConfig();
    }

    /** @hidden */
    _ensureCdnKeys(): Promise<void> {
        return this._network.cdnKeys.load();
    }

    /** @hidden */
    _makeSender(
        dcId: number,
        onBreak: (dcId: number, reason?: ConnectionBreakReason) => void,
        authKey?: AuthKey,
        autoReconnect = true,
        tempBinding?: SenderTempBinding,
        media = false
    ): MTProtoSender {
        return makeOwnSender(this, { dcId, authKey, tempBinding, autoReconnect, isForFiles: media, onBreak });
    }

    /** @hidden */
    _connectSender(sender: MTProtoSender, dcId: number, connection?: Connection, mediaCluster = false): Promise<MTProtoSender> {
        return connectOwnSender(this as unknown as TelegramClient, sender, dcId, connection, mediaCluster);
    }

    /** @hidden */
    getSender(dcId: number): Promise<MTProtoSender> {
        return dcId ? this._network.getSession(dcId).ensureConnected() : Promise.resolve(this._sender!);
    }

    _leaseSender(dcId: number): Promise<SessionLease> {
        return dcId ? this._network.lease(dcId) : Promise.resolve({ sender: this._sender!, release: () => {} });
    }

    async getDC(dcId: number, download: boolean): Promise<DcAddress> {
        throw new Error("Cannot be called from here!");
    }

    invoke<R extends Api.AnyRequest>(request: R): Promise<R["__response"]> {
        throw new Error("Cannot be called from here!");
    }
}
