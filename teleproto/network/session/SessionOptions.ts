import type { AuthKey } from "../../crypto/AuthKey";
import type { Logger } from "../../extensions/Logger";
import type { Api } from "../../tl";
import type { Connection } from "../connection/Connection";
import type { ServerClock } from "../mtproto/clock/ServerClock";
import type { AttemptLimits } from "./connecting/AttemptLimits";
import type { ConnectionBreakReason } from "./SessionStopped";
import type { UpdateConnectionState } from "./UpdateConnectionState";

export type SenderLifecycle = "disconnected" | "connecting" | "connected" | "reconnecting" | "dead";

export type LifecycleEvent = "connecting" | "connect" | "disconnect" | "reconnecting";

export type SessionPurpose = "requests" | "download" | "upload" | "content" | "logout";

export interface SessionOwner {
    readonly _bot?: boolean;
    _isOnline?(): boolean;
    _errorHandler?(error: Error): Promise<void>;
    _buildInitConnection(query: Api.AnyRequest, dcId?: number): { getBytes(): Buffer };
}

export interface Rest {
    readonly afterMs: number;
    readonly isExact: boolean;
}

export interface SessionCallbacks {
    authKeyCallback?(authKey: AuthKey | undefined, dcId: number): Promise<void> | void;
    updateCallback?(client: SessionOwner, update: UpdateConnectionState | Api.TypeUpdates): void;
    lifecycleCallback?(event: LifecycleEvent): void;
    autoReconnectCallback?(): Promise<void> | void;
    onConnectionBreak?(dcId: number, reason?: ConnectionBreakReason): void;
    onAttemptFailed?(error: Error): Promise<void> | void;
    onUnreadable?(error: Error): void;
    onTemporaryKey?(key: AuthKey, wasRefused: boolean): void;
}

export interface SessionOptions extends SessionCallbacks {
    logger: Logger;
    dcId: number;
    client: SessionOwner;
    isMainSender: boolean;
    purpose?: SessionPurpose;
    isHome?(): boolean;
    prefersTemporaryKeys?: boolean;
    clock?: ServerClock;
    limits?: AttemptLimits;
    rest?(): Rest | undefined;
    retries?: number;
    reconnectRetries?: number;
    autoReconnect?: boolean;
    connectTimeout?: number | null;
    securityChecks?: boolean;
    nextConnection?(): Connection;
}
