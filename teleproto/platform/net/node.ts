import dns from "node:dns";
import nodeNet from "node:net";
import { openSocket } from "./openSocket";
import type { ConnectOptions, HostAddress } from "./types";

export { httpConnect } from "./httpConnect";
export { socksConnect } from "./socksConnect";

export type Socket = nodeNet.Socket;

export const tcp = true;

export function createSocket(): Socket {
    return new nodeNet.Socket();
}

export function isIP(host: string): number {
    return nodeNet.isIP(host);
}

export function lookup(host: string): Promise<HostAddress[]> {
    return new Promise((resolve, reject) => {
        dns.lookup(host, { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
    });
}

export function connect(options: ConnectOptions): Promise<Socket> {
    return openSocket(options, async (socket) => socket);
}
