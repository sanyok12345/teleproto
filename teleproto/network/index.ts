export { MTProtoSession } from "./session/MTProtoSession";
export { MTProtoSender, MTProtoSender as Session } from "../compat/network/MTProtoSender";
export type {
    SessionOptions,
    SenderLifecycle,
    SenderTempBinding,
    ConnectionBreakReason,
    LifecycleEvent,
} from "../compat/network/MTProtoSender";
export { SessionLink } from "./session/link/SessionLink";
export type { LinkClose, LinkCloseReason } from "./session/link/LinkClose";
export { RequestState } from "../compat/network/RequestState";
export { UpdateConnectionState } from "./session/UpdateConnectionState";
export { SessionState } from "../compat/network/SessionState";

export { PlainSender, PlainSender as MTProtoPlainSender } from "./mtproto/keyExchange/PlainSender";
export { doAuthentication } from "../compat/network/authKeyExchange";

export {
    Connection,
    ConnectionTCPFull,
    ConnectionTCPAbridged,
    ConnectionTCPIntermediate,
    ConnectionTCPPaddedIntermediate,
    ConnectionTCPObfuscated,
} from "./connection";

export {
    Transport,
    TcpTransport,
    SocksTransport,
    HttpProxyTransport,
    MTProxyTransport,
    WebSocketTransport,
    WebProxyTransport,
} from "./transport";
export type {
    SocksTransportOptions,
    HttpProxyTransportOptions,
    MTProxyTransportOptions,
} from "./transport";
export { NetSocket } from "./transport/socket/NetSocket";
export { WebSocketSocket } from "./transport/socket/WebSocketSocket";
export type { SocketInterface, SocketFactory, PacketReader } from "./transport/socket/types";

export { SessionSlot, SessionSlot as SenderSlot, SlotRemovedError } from "./dc/pool/SessionSlot";
export type { SenderSlotState, SenderSlotDeathReason, SenderSlotOptions } from "./dc/pool/SessionSlot";
export { SessionPool, SessionPool as Network } from "./dc/pool/SessionPool";
export type { NetworkOptions, SessionLease } from "./dc/pool/SessionPool";
export { ConnectThrottle } from "../compat/network/ConnectThrottle";
export { DcState, DcState as Dcenter, DcStateRegistry, DcStateRegistry as DcenterRegistry } from "../compat/network/Dcenter";
export { DcAddressBook } from "../compat/network/DcAddressBook";
export type { DcAddress } from "./dc/addresses/builtInAddresses";
export * from "./dc/dcId";

export { MediaAbortError, CdnRedirectError } from "../errors/FileErrors";
