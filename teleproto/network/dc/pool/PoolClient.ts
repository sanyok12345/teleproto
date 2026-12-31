import type { AuthKey } from "../../../crypto/AuthKey";
import type { Logger } from "../../../extensions/Logger";
import type { Api } from "../../../tl";
import type { Route } from "../../session/connecting/Route";
import type { MTProtoSession } from "../../session/MTProtoSession";
import type { SessionOptions } from "../../session/SessionOptions";
import type { DcAddress } from "../addresses/builtInAddresses";
import type { RouteOptions } from "../addresses/DcRoute";
import type { DcState, DcStateRegistry } from "./DcState";

export interface SessionLease<S extends MTProtoSession = MTProtoSession> {
    sender: S;
    release: () => void;
}

export interface PoolClient<S extends MTProtoSession = MTProtoSession> {
    readonly session: { readonly dcId: number; setAuthKey(key: AuthKey | undefined, dcId: number): void; save(): unknown };
    readonly _sender?: Pick<MTProtoSession, "userDisconnected">;
    readonly _connectedDeferred: { readonly promise: Promise<void> };
    readonly _dcenters: DcStateRegistry;
    readonly _addresses: { isCdn(dcId: number): boolean };
    readonly _log: Logger;
    readonly _requestRetries: number;
    _usePfs(): boolean;
    _ownAddress(dcId: number, isMedia?: boolean): Promise<DcAddress | undefined>;
    _makeSession(dc: DcState, options: Partial<SessionOptions>): S;
    _route(dcId: number, options?: RouteOptions): Route;
    invoke<R extends Api.AnyRequest>(request: R): Promise<R["__response"]>;
    invokeWithSender<R extends Api.AnyRequest>(request: R, lease: SessionLease<S>, options?: Api.ApiCallOptions): Promise<R["__response"]>;
}
