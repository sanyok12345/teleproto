import type { Connection } from "../connection/Connection";
import { ConnectionTCPObfuscated } from "../connection/Obfuscation";
import { ProxyRejectedError } from "../../errors/ProxyRejectedError";
import { net } from "../../platform";
import { ProxyHost, blameProxy, type ProxyDial } from "./proxy/ProxyHost";
import { Transport, type ResolvedTransport } from "./Transport";

const DEFAULT_TIMEOUT_S = 10;

export interface SocksTransportOptions {
    host: string;
    port: number;
    version: 4 | 5;
    /** SOCKS5 only. */
    username?: string;
    /** SOCKS5 only. */
    password?: string;
    /** Proxy handshake timeout in seconds. Defaults to 10. */
    timeout?: number;
}

export async function openSocksTunnel(
    options: SocksTransportOptions,
    ip: string,
    port: number,
    dial: ProxyDial = {}
): Promise<{ socket: net.Socket }> {
    const { host, version, username, password } = options;
    let isAccepted = false;
    try {
        const socket = await net.socksConnect({
            ...dial,
            host,
            port: options.port,
            version,
            username,
            password,
            timeoutMs: (options.timeout || DEFAULT_TIMEOUT_S) * 1000,
            destination: { host: ip, port },
            loginError: () => new ProxyRejectedError(`SOCKS5 proxy ${host}:${options.port} rejected the credentials`),
            onAccepted: () => (isAccepted = true),
        });
        return { socket };
    } catch (error) {
        if (isAccepted) throw error;
        return blameProxy(error);
    }
}

/** Connects to Telegram through a SOCKS4 or SOCKS5 proxy. */
export class SocksTransport extends Transport {
    constructor(readonly options: SocksTransportOptions) {
        super();
    }

    resolve(connection?: typeof Connection, prefersIpv6 = () => false): ResolvedTransport {
        const { options } = this;
        const proxy = new ProxyHost(options, prefersIpv6);
        return {
            connection: connection ?? ConnectionTCPObfuscated,
            socket: proxy.socketFactory((ip, port, dial) => openSocksTunnel(options, ip, port, dial)),
            proxied: true,
            tunnel: true,
            release: () => proxy.forget(),
        };
    }
}
