import type { AuthKey } from "../../../crypto/AuthKey";
import type { Logger } from "../../../extensions/Logger";
import type { Api } from "../../../tl";
import type { Route } from "../../session/connecting/Route";
import type { MTProtoSession } from "../../session/MTProtoSession";
import type { SessionOptions } from "../../session/SessionOptions";
import type { DcState, DcStateRegistry } from "./DcState";

export interface SessionLease {
    sender: MTProtoSession;
    release: () => void;
}

export interface PoolClient {
    readonly session: { readonly dcId: number; setAuthKey(key: AuthKey | undefined, dcId: number): void; save(): unknown };
    readonly _sender?: Pick<MTProtoSession, "userDisconnected">;
    readonly _connectedDeferred: { readonly promise: Promise<void> };
    readonly _dcenters: DcStateRegistry;
    readonly _addresses: { isCdn(dcId: number): boolean };
    readonly _log: Logger;
    readonly _requestRetries: number;
    _usePfs(): boolean;
    getDC(dcId: number, isMedia: boolean): Promise<unknown>;
    _makeSession(dc: DcState, options: Partial<SessionOptions>): MTProtoSession;
    _route(dcId: number, isMedia?: boolean): Route;
    invoke<R extends Api.AnyRequest>(request: R): Promise<R["__response"]>;
    invokeWithSender<R extends Api.AnyRequest>(request: R, lease: SessionLease, options?: Api.ApiCallOptions): Promise<R["__response"]>;
}
