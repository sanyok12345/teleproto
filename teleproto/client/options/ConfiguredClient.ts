import type { SocketFactory as LegacySocketFactory } from "../../compat/extensions/SocketInterface";
import { IGE } from "../../crypto/IGE";
import { EntityCache } from "../../entityCache";
import { Logger, type LogLevel } from "../../extensions/Logger";
import type { ResolvedTransport } from "../../network/transport/Transport";
import type { PasskeyAuthenticator } from "../../platform";
import { Session, StoreSession } from "../../sessions";
import type { Api } from "../../tl";
import { version } from "../../Version";
import { RepeatPolicy } from "../rpc/RepeatPolicy";
import { chooseTransport } from "./chooseTransport";
import { appParams, describeApp } from "./initConnection";
import type { TelegramClientParams } from "./TelegramClientParams";

const LONGEST_FLOOD_SLEEP_S = 24 * 60 * 60;

const defaultParams = {
    useIPV6: false,
    testServers: false,
    timeout: 10,
    connectionRetries: Infinity,
    reconnectRetries: Infinity,
    retryDelay: 1000,
    downloadRetries: 5,
    autoReconnect: true,
    channelPollInterval: 1000,
    channelPollRequestInterval: 250,
    channelPollConcurrency: 10,
};

function positive(name: string, value: number): number {
    if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer`);
    return value;
}

function notNegative(name: string, value: number): number {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative safe integer`);
    return value;
}

function sessionOf<S extends Session>(session: string | S): S {
    const opened = session && typeof session === "string" ? new StoreSession(session) : session;
    if (!(opened instanceof Session)) throw new Error("Only StringSession and StoreSessions are supported currently :( ");
    return opened as S;
}

export abstract class ConfiguredClient<S extends Session = Session> {
    /** The current teleproto version. */
    __version__ = version;
    /** @hidden */
    public _log: Logger;
    public session: S;
    public apiHash: string;
    public apiId: number;
    public passkeyAuthenticator?: PasskeyAuthenticator;
    /** @deprecated The socket factory passed as `networkSocket`; use `transport`. */
    public networkSocket?: LegacySocketFactory;
    /** @hidden */
    public _transport: ResolvedTransport;
    /** @hidden */
    public _initRequest: Api.InitConnection;
    protected readonly initParams: Api.JsonObjectValue[];
    protected readonly _pfs: boolean;
    /** @hidden */
    public _entityCache: EntityCache;
    /** @hidden */
    readonly _repeatPolicy: RepeatPolicy;
    /** @hidden */
    public _downloadRetries: number;
    /** @hidden */
    public _connectionRetries: number;
    /** @hidden */
    public _reconnectRetries: number;
    /** @hidden */
    public _retryDelay: number;
    /** @hidden */
    public _timeout: number;
    /** @hidden */
    public _autoReconnect: boolean;
    /** @hidden */
    public _keepAliveInterval?: number;
    /** @hidden */
    public _useIPV6: boolean;
    /** @hidden */
    public _testServers: boolean;
    /** @hidden */
    _securityChecks: boolean;
    /** @hidden */
    _maxConcurrentDownloads: number;
    /** @hidden */
    public _channelPollInterval: number;
    /** @hidden */
    public _channelPollRequestInterval: number;
    /** @hidden */
    public _channelPollConcurrency: number;
    /** @hidden */
    public _channelGapBackfill: number;
    /** @hidden */
    public readonly _sequentialUpdates: boolean | "chat";
    /** @hidden */
    public readonly _catchUp: boolean;
    /** @hidden */
    public _reCaptchaCallback?: (siteKey: string, action?: string) => Promise<string>;

    constructor(session: string | S, apiId: number, apiHash: string, clientParams: TelegramClientParams) {
        const params = { ...defaultParams, ...clientParams };
        if (!apiId || !apiHash) throw new Error("Your API ID or Hash cannot be empty or undefined");
        this._log = params.baseLogger || new Logger();
        this._log.info(`Running teleproto version ${version} (crypto: ${IGE.backend()})`);
        this.session = sessionOf(session);
        this.apiId = apiId;
        this.apiHash = apiHash;
        this.passkeyAuthenticator = params.passkeyAuthenticator;
        this._reCaptchaCallback = params.reCaptchaCallback;
        this._repeatPolicy = new RepeatPolicy(params);
        this._downloadRetries = params.downloadRetries;
        this._connectionRetries = params.connectionRetries;
        this._reconnectRetries = params.reconnectRetries;
        this._retryDelay = params.retryDelay || 0;
        this._timeout = params.timeout;
        this._autoReconnect = params.autoReconnect;
        this._keepAliveInterval = params.keepAliveInterval;
        this._useIPV6 = params.useIPV6;
        this._testServers = params.testServers;
        this._securityChecks = params.securityChecks ?? true;
        this._pfs = !!params.pfs;
        this._maxConcurrentDownloads = params.maxConcurrentDownloads || 1;
        this._sequentialUpdates = params.sequentialUpdates === "chat" ? "chat" : !!params.sequentialUpdates;
        this._catchUp = params.catchUp !== false;
        this._channelPollInterval = positive("channelPollInterval", params.channelPollInterval);
        this._channelPollRequestInterval = positive("channelPollRequestInterval", params.channelPollRequestInterval);
        this._channelPollConcurrency = positive("channelPollConcurrency", params.channelPollConcurrency);
        this._channelGapBackfill = notNegative("channelGapBackfill", params.channelGapBackfill ?? 0);
        this._transport = chooseTransport(params, this._log, () => this._useIPV6);
        this.networkSocket = params.networkSocket;
        this._initRequest = describeApp(apiId, params, this._transport.clientProxy);
        this.initParams = appParams(params.initParams);
        this._entityCache = new EntityCache(params.entityCache);
    }

    /**
     * The in-memory entity cache. Exposes `size`, `has`, `delete` and
     * `clear` so stale peers can be invalidated without touching internals.
     * See {@link TelegramClientParams.entityCache} for bounding it.
     */
    get entityCache(): EntityCache {
        return this._entityCache;
    }

    /** @hidden */
    get _requestRetries(): number {
        return this._repeatPolicy.sends;
    }

    set _requestRetries(sends: number) {
        this._repeatPolicy.sends = sends;
    }

    /** @hidden */
    get _floodSleepThreshold(): number {
        return this._repeatPolicy.floodSleepS;
    }

    set _floodSleepThreshold(seconds: number) {
        this._repeatPolicy.floodSleepS = seconds;
    }

    get floodSleepThreshold() {
        return this._floodSleepThreshold;
    }

    set floodSleepThreshold(value: number) {
        this._floodSleepThreshold = Math.min(value || 0, LONGEST_FLOOD_SLEEP_S);
    }

    set maxConcurrentDownloads(value: number) {
        this._maxConcurrentDownloads = value;
    }

    setLogLevel(level: LogLevel) {
        this._log.setLevel(level);
    }

    get logger() {
        return this._log;
    }
}
