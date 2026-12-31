import { LegacySocketTransport } from "../../compat/LegacySocketTransport";
import { isLegacyProxyConnection } from "../../compat/network/connection/TCPMTProxy";
import type { Logger } from "../../extensions/Logger";
import type { Connection } from "../../network/connection/Connection";
import { TcpTransport } from "../../network/transport/TcpTransport";
import type { ResolvedTransport, Transport } from "../../network/transport/Transport";
import { WebSocketTransport } from "../../network/transport/WebSocketTransport";
import { net } from "../../platform";
import { proxyTransport } from "./ProxyInterface";
import type { TelegramClientParams } from "./TelegramClientParams";

export function chooseTransport(params: TelegramClientParams, log: Logger, prefersIpv6: () => boolean): ResolvedTransport {
    const { connection, proxy, transport } = params;
    if (connection && !(connection instanceof Function)) throw new Error("Connection should be a class not an instance");
    if (proxy && transport) throw new Error("Pass either transport or proxy, not both");
    const framing = ownFraming(connection, log);
    return transportOf(params, log).resolve(framing, prefersIpv6);
}

function ownFraming(connection: typeof Connection | undefined, log: Logger): typeof Connection | undefined {
    if (!isLegacyProxyConnection(connection)) return connection;
    log.warn("connection: proxy connection classes are deprecated: the proxy picks its own framing, remove the connection option");
    return undefined;
}

function transportOf({ networkSocket, proxy, transport }: TelegramClientParams, log: Logger): Transport {
    if (networkSocket) {
        if (transport) throw new Error("transport replaces networkSocket: pass only transport");
        log.warn(
            "networkSocket is deprecated: use the transport option (TcpTransport, WebSocketTransport, SocksTransport, HttpProxyTransport, MTProxyTransport) or your own Transport"
        );
        return new LegacySocketTransport(networkSocket, proxy);
    }
    if (transport) return transport;
    if (proxy) return proxyTransport(proxy);
    return net.tcp ? new TcpTransport() : new WebSocketTransport();
}
