import nodeNet from "node:net";
import type { HttpConnectOptions, HttpConnectResponse, SocksConnectOptions } from "./types";

export type Socket = nodeNet.Socket;

export const tcp = true;

export function createSocket(): Socket {
    return new nodeNet.Socket();
}

export function isIP(host: string): number {
    return nodeNet.isIP(host);
}

function httpModule(tls: boolean): typeof import("node:http") {
    return tls ? require("node:https") : require("node:http");
}

export function httpConnect(options: HttpConnectOptions): Promise<HttpConnectResponse<Socket>> {
    const request = httpModule(options.tls).request({
        host: options.host,
        port: options.port,
        method: "CONNECT",
        path: options.target,
        headers: options.headers,
        agent: false,
        signal: options.signal,
    });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => request.destroy(options.timeoutError()), options.timeoutMs);
        request.once("connect", (response, socket, head) => {
            clearTimeout(timer);
            resolve({ statusCode: response.statusCode, statusMessage: response.statusMessage, socket, head });
        });
        request.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        request.end();
    });
}

export async function socksConnect({ signal, ...options }: SocksConnectOptions): Promise<Socket> {
    const { SocksClient } = require("socks") as typeof import("socks");
    const client = new SocksClient({
        proxy: {
            host: options.host,
            port: options.port,
            type: options.version,
            userId: options.username,
            password: options.password,
        },
        command: "connect",
        timeout: options.timeoutMs,
        destination: options.destination,
    });
    const cancel = () => client["socket"]?.destroy();
    try {
        return await new Promise<Socket>((resolve, reject) => {
            client.once("established", ({ socket }) => resolve(socket));
            client.once("error", reject);
            client.connect();
            signal?.addEventListener("abort", cancel, { once: true });
        });
    } finally {
        signal?.removeEventListener("abort", cancel);
    }
}
