import type { Connection } from "../connection/Connection";
import { ConnectionTCPObfuscated } from "../connection/Obfuscation";
import { ProxyRejectedError } from "../../errors/ProxyRejectedError";
import { Buffer, net } from "../../platform";
import { ProxyHost, type ProxyDial } from "./proxy/ProxyHost";
import type { Tunnel } from "./socket/NetSocket";
import { Transport, type ResolvedTransport } from "./Transport";

const DEFAULT_TIMEOUT_S = 10;
const HTTPS_PORT = 443;

export interface HttpProxyTransportOptions {
    host: string;
    port: number;
    /** Sent with Basic authentication. */
    username?: string;
    password?: string;
    /** Connect to the proxy itself over TLS (an HTTPS proxy). Defaults to false. */
    tls?: boolean;
    /** Proxy handshake timeout in seconds. Defaults to 10. */
    timeout?: number;
}

async function openHttpTunnel(options: HttpProxyTransportOptions, ip: string, port: number, dial: ProxyDial): Promise<Tunnel> {
    const { host, username = "", password = "", timeout } = options;
    const target = `${ip.includes(":") ? new URL(`http://[${ip}]`).hostname : ip}:${port}`;
    const headers: Record<string, string> = { Host: target };
    if (username || password) headers["Proxy-Authorization"] = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
    const seconds = timeout || DEFAULT_TIMEOUT_S;
    const { statusCode, statusMessage, socket, head } = await net.httpConnect({
        ...dial,
        host,
        port: options.port,
        tls: !!options.tls,
        target,
        headers,
        timeoutMs: seconds * 1000,
        timeoutError: () => new Error(`HTTP proxy ${host}:${options.port} did not answer within ${seconds}s`),
    });
    if (String(statusCode).startsWith("2")) return { socket, head };
    socket.destroy();
    const message = `HTTP proxy refused CONNECT to ${target}: ${statusCode} ${statusMessage}`.trim();
    const isFinal = statusCode === 407 || (statusCode === 403 && port === HTTPS_PORT);
    throw isFinal ? new ProxyRejectedError(message) : new Error(message);
}

/** Connects to Telegram through an HTTP proxy that supports CONNECT tunnels. */
export class HttpProxyTransport extends Transport {
    constructor(readonly options: HttpProxyTransportOptions) {
        super();
    }

    resolve(connection?: typeof Connection, prefersIpv6 = () => false): ResolvedTransport {
        const { options } = this;
        const proxy = new ProxyHost(options, prefersIpv6);
        return {
            connection: connection ?? ConnectionTCPObfuscated,
            socket: proxy.socketFactory((ip, port, dial) => openHttpTunnel(options, ip, port, dial)),
            tunnel: true,
            release: () => proxy.forget(),
        };
    }
}
