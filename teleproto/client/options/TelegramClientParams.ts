import type { SocketFactory as LegacySocketFactory } from "../../compat/extensions/SocketInterface";
import type { EntityCacheOptions } from "../../entityCache";
import type { Logger } from "../../extensions/Logger";
import type { Connection } from "../../network/connection/Connection";
import type { Transport } from "../../network/transport/Transport";
import type { PasskeyAuthenticator } from "../../platform";
import type { TransferBalance } from "../files/FileTransfers";
import type { InitParamValue } from "../jsonValues";
import type { ProxyInterface } from "./ProxyInterface";

export interface DownloadPoolOptions {
    partSize?: number;
    sessions?: number;
    inflightPerDc?: number;
    download?: TransferBalance & Record<string, unknown>;
    upload?: TransferBalance & Record<string, unknown>;
    /** Closes a connection for files as soon as it has been idle that long, `0` never. By default it ends with its next ping after five minutes. */
    idleTimeoutMs?: number;
    /** Least pause in milliseconds between two starts of the same connection for files. Defaults to 0. */
    sessionStartupDelayMs?: number;
    /** Has no effect, use `sessions`. */
    maxSessions?: number;
    /** Has no effect. */
    requestRetries?: number;
    /** Has no effect. */
    requestDeadlineMs?: number;
    /** Whether files may come from the content servers of Telegram. Defaults to `true`, except over WebSocket. */
    cdnSupported?: boolean;
}

/**
 * Interface for creating a new client.
 * All of these have a default value and you should only change those if you know what you are doing.
 */
export interface TelegramClientParams {
    /** MTProto packet framing. Defaults to `ConnectionTCPObfuscated` from `teleproto/network/connection`. */
    connection?: typeof Connection;
    /**
     * Whether to connect to the servers through IPv6 or not. By default this is false.
     * A saved session goes on with the kind of address it has, and IPv4 is used all the same when no IPv6 address can be reached.
     */
    useIPV6?: boolean;
    /**
     * Whether to connect to Telegram's test environment instead of production.
     *
     * When `true`:
     * - The client starts from test DC2 (`149.154.167.40`). DC routing follows the same
     *   path as production: `help.GetConfig` is the runtime source of truth, with the
     *   built-in test seed table (DC1/DC2/DC3) used as a fallback.
     * - You must use a test phone number of the form `99966<dc><4 digits>`; the login
     *   code is the DC digit repeated 5 times (e.g. `22222` for DC2).
     * - Test sessions are not interchangeable with production sessions.
     *
     * Defaults to `false`.
     */
    testServers?: boolean;
    /**
     * The timeout in seconds for establishing a TCP connection to a DC.
     * An address that exceeds it is closed, the attempt fails fast and the
     * next attempt rotates to an alternative address of that DC.
     */
    timeout?: number;
    /**
     * How many times a request is sent at most when Telegram has a passing trouble, asks to wait no longer than
     * {@link TelegramClientParams.floodSleepThreshold} or names another data center. After a trouble the pauses
     * double from one second to about a minute. Defaults to 5, and to more while all pauses of the request together
     * stay within 60 seconds, 8 for bots.
     */
    requestRetries?: number;
    /**
     * How many failed attempts `connect()` repeats before it gives up. Defaults to no limit.
     */
    connectionRetries?: number;
    /**
     * How many times to reconnect before giving up. This happens after the initial connection is finished<br/>
     * defaults to infinity
     */
    reconnectRetries?: number;
    /**
     * How the client reaches Telegram: `TcpTransport` (default; `WebSocketTransport` where TCP is unavailable), `SocksTransport`, `HttpProxyTransport`,
     * `MTProxyTransport`, `WebSocketTransport` or `WebProxyTransport`.
     */
    transport?: Transport;
    /** @deprecated Use `transport`: `MTProxyTransport`, `SocksTransport` or `WebProxyTransport`. */
    proxy?: ProxyInterface;
    /** @deprecated Use `transport`: `TcpTransport`, `WebSocketTransport`, `SocksTransport`, or your own `Transport`. */
    networkSocket?: LegacySocketFactory;
    /** Has no effect: file transfers repeat on their own, see `downloadPool`. */
    downloadRetries?: number;
    /** Has no effect: the pauses between connection attempts follow those of Telegram's own apps. */
    retryDelay?: number;
    /**Whether reconnection should be retried connection_retries times automatically if Telegram disconnects us or not. defaults to true */
    autoReconnect?: boolean;
    /**
     * Deliver updates one at a time, awaiting all handlers. Defaults to false. Slow handlers accumulate queued updates;
     * destroy clears pending work. `"chat"` keeps the order within each chat while different chats run in parallel.
     */
    sequentialUpdates?: boolean | "chat";
    /**
     * Fetch the updates missed while offline when the session has a saved update state.
     * `false` starts from the current state instead, like the Bot API's `drop_pending_updates`. Defaults to true.
     */
    catchUp?: boolean;
    /** Flood waits up to this many seconds (inclusive) are slept through and retried; longer ones throw `FloodWaitError`. Defaults to 60. */
    floodSleepThreshold?: number;
    /**
     * Device model to be sent when creating the initial connection. Defaults to os.type().toString().
     */
    deviceModel?: string;
    /**
     * System version to be sent when creating the initial connection. defaults to os.release().toString() -.
     */
    systemVersion?: string;
    /**
     * App version to be sent when creating the initial connection. Defaults to 1.0.
     */
    appVersion?: string;
    /**
     * Language code to be sent when creating the initial connection. Defaults to 'en'.
     */
    langCode?: string;
    /**
     * Language pack of the app. `langCode` is sent only together with it. Defaults to empty.
     */
    langPack?: string;
    /**
     * Use temporary auth keys (perfect forward secrecy) for file transfers. Defaults to false;
     * also turned on when Telegram asks for it with `tmp_sessions` in the config.
     */
    pfs?: boolean;
    /**
     * System lang code to be sent when creating the initial connection. Defaults to 'en'.
     */
    systemLangCode?: string;
    /**
     * Extra keys for `initConnection.params`, merged over the built-in `tz_offset`.
     * A key set to `undefined` is not sent, e.g. `{ tz_offset: undefined }`.
     */
    initParams?: { [key: string]: InitParamValue | undefined };
    /**
     * Instance of Logger to use. <br />
     * If a `Logger` is given, it'll be used directly. If nothing is given, the default logger will be used. <br />
     * To create your own Logger make sure you extends teleproto logger {@link Logger} and override `log` method.
     */
    baseLogger?: Logger;
    /** Has no effect: Telegram sets how many downloads run at once, `downloadPool` tunes each of them. */
    maxConcurrentDownloads?: number;
    /**
     * Refuse messages of another session, repeated ones and those that Telegram sent more than 300 seconds ago.
     * Defaults to `true`.
     */
    securityChecks?: boolean;
    /**
     * TCP keep-alive probe interval in milliseconds. Defaults to the one of the operating system.
     * Set to 0 to disable keep-alive probes.
     */
    keepAliveInterval?: number;
    /**
     * Callback for handling reCAPTCHA verification.
     * It should return the token obtained after solving the CAPTCHA.
     * `action` names what the token is asked for, for example `signup`.
     */
    reCaptchaCallback?: (siteKey: string, action?: string) => Promise<string>;
    /** Creates and uses passkeys for `signInWithPasskey` and `addPasskey`. Defaults to the WebAuthn of the environment. */
    passkeyAuthenticator?: PasskeyAuthenticator;
    downloadPool?: DownloadPoolOptions;
    /** Channel polling fallback in milliseconds when Telegram omits timeout. Defaults to 1000. */
    channelPollInterval?: number;
    /**
     * Minimum spacing in milliseconds between scheduled channel RPCs. Defaults to 250; not a Telegram rate guarantee.
     * Missed updates of channels are fetched without it, unless Telegram asked to slow down or the spacing is longer than the default.
     */
    channelPollRequestInterval?: number;
    /** Maximum concurrent scheduled channel RPCs. Defaults to 10. More watched channels increase polling latency. */
    channelPollConcurrency?: number;
    /**
     * Most messages fetched with `messages.getHistory` to fill a channel gap after
     * `channelDifferenceTooLong`. Defaults to 0: only the latest messages are delivered.
     */
    channelGapBackfill?: number;
    /**
     * Bounds the in-memory entity cache (the hot working set of resolved
     * peers; the session remains the storage tier).
     *
     * omitted / `true` - default limit (4096 peers per user/chat segment);
     * `false` - disabled, peers are resolved straight from the session store;
     * `{ max?, ttl? }` - explicit policy, `ttl` in milliseconds, `{ max: 0 }` for an unbounded cache.
     */
    entityCache?: EntityCacheOptions;
}
