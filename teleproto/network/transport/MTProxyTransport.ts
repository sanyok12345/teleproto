import type { Connection, ConnectionInterfaceParams } from "../connection/Connection";
import { ConnectionTCPObfuscated } from "../connection/Obfuscation";
import { IntermediatePacketCodec, PaddedIntermediatePacketCodec } from "../connection/IntermediateCodec";
import { net } from "../../platform";
import { FakeTlsSocket } from "./proxy/FakeTlsSocket";
import { fakeTlsHandshake } from "./proxy/fakeTlsHandshake";
import { ProxyHost } from "./proxy/ProxyHost";
import { parseProxySecret, type ProxySecret } from "./proxy/proxySecret";
import { Transport, ownFraming, type ResolvedTransport } from "./Transport";

export { parseProxySecret, readProxySecret, type ProxySecret } from "./proxy/proxySecret";

export interface MTProxyTransportOptions {
    host: string;
    port: number;
    /** Hex, base64 or base64url: 16 bytes, `dd` + 16 bytes, or `ee` + 16 bytes + domain. */
    secret: string;
}

export function mtproxyConnection(host: string, port: number, { key, padded, fakeTlsDomain }: ProxySecret): typeof Connection {
    return class MTProxyConnection extends ConnectionTCPObfuscated {
        PacketCodecClass = padded ? PaddedIntermediatePacketCodec : IntermediatePacketCodec;

        constructor(params: ConnectionInterfaceParams) {
            super({ ...params, ip: host, port });
            this.secret = key;
            this.fakeTls = !!fakeTlsDomain;
        }

        get usesRandomPadding(): boolean {
            return padded;
        }

        protected async handshake(): Promise<void> {
            if (fakeTlsDomain) {
                await fakeTlsHandshake(this.socket, key, fakeTlsDomain, this.serverTime());
                this.socket = new FakeTlsSocket(this.socket);
            }
            await super.handshake();
        }
    };
}

/** Connects to Telegram through an MTProto proxy. */
export class MTProxyTransport extends Transport {
    constructor(readonly options: MTProxyTransportOptions) {
        super();
    }

    resolve(connection?: typeof Connection, prefersIpv6 = () => false): ResolvedTransport {
        const { host, port, secret } = this.options;
        const parsed = parseProxySecret(secret);
        const proxy = new ProxyHost({ host }, prefersIpv6);
        return {
            connection: ownFraming("MTProxyTransport", mtproxyConnection(host, port, parsed), connection),
            socket: proxy.socketFactory(async (ip, port, dial) => ({ socket: await net.connect({ host: ip, port, ...dial }) })),
            clientProxy: { address: host, port },
            tunnel: !!parsed.fakeTlsDomain,
            release: () => proxy.forget(),
        };
    }
}
