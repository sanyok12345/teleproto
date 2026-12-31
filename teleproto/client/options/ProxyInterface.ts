import { MTProxyTransport } from "../../network/transport/MTProxyTransport";
import { SocksTransport } from "../../network/transport/SocksTransport";
import type { Transport } from "../../network/transport/Transport";
import { WebProxyTransport, type WebProxyOptions } from "../../network/transport/WebProxyTransport";

/** @deprecated Use the `transport` client option. */
export type WebProxyType = WebProxyOptions & { WEB: true };

/** @deprecated Use the `transport` client option. */
export type ProxyInterface =
    | { MTProxy: true; ip: string; port: number; secret: string; timeout?: number }
    | {
          socksType: 4 | 5;
          ip: string;
          port: number;
          username?: string;
          password?: string;
          timeout?: number;
      }
    | WebProxyType;

export function proxyTransport(proxy: ProxyInterface): Transport {
    if ("WEB" in proxy) {
        const { WEB: _, ...options } = proxy;
        return new WebProxyTransport(options);
    }
    if ("MTProxy" in proxy) return new MTProxyTransport({ host: proxy.ip, port: proxy.port, secret: proxy.secret });
    const { ip: host, port, socksType: version, username, password, timeout } = proxy;
    return new SocksTransport({ host, port, version, username, password, timeout });
}
