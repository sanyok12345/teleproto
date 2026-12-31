import { SessionPool as Pool, type SessionLease as Lease } from "../../network/dc/pool/SessionPool";
import type { MTProtoSender } from "./MTProtoSender";

export type { NetworkOptions } from "../../network/dc/pool/SessionPool";

export type SessionLease = Lease<MTProtoSender>;
export type SessionPool = Pool<MTProtoSender>;
export const SessionPool = Pool<MTProtoSender>;

export { SessionPool as Network };
