import type { ConnectOptions, HostAddress, HttpConnectOptions, HttpConnectResponse, SocksConnectOptions, TcpSocket } from "./types";

export { isIP } from "./ip";

export type Socket = TcpSocket;

export const tcp = false;

function unavailable(): Error {
    return new Error("TCP sockets are not available in this environment: use WebSocketTransport or WebProxyTransport");
}

export function createSocket(): Socket {
    throw unavailable();
}

export function lookup(_host: string): Promise<HostAddress[]> {
    return Promise.reject(unavailable());
}

export function connect(_options: ConnectOptions): Promise<Socket> {
    return Promise.reject(unavailable());
}

export function httpConnect(_options: HttpConnectOptions): Promise<HttpConnectResponse<Socket>> {
    return Promise.reject(unavailable());
}

export function socksConnect(_options: SocksConnectOptions): Promise<Socket> {
    return Promise.reject(unavailable());
}
