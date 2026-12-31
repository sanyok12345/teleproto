import { net } from "../../../platform";
import { NetSocket, type Tunnel } from "../socket/NetSocket";
import type { SocketFactory } from "../socket/types";
import { NameLookup } from "./NameLookup";

const WORKED_LAST = -1;

export type ProxyDial = Pick<net.ConnectOptions, "addresses" | "onConnected" | "signal">;

type OpenTunnel = (ip: string, port: number, dial: ProxyDial) => Promise<Tunnel>;

export function blameProxy(error: unknown): never {
    throw Object.assign(error as Error, { proxyFailed: true });
}

export class ProxyHost {
    private readonly lookup = new NameLookup();
    private readonly experience = new Map<string, number>();
    private failures = 0;

    constructor(
        private readonly proxy: { readonly host: string },
        private readonly prefersIpv6: () => boolean
    ) {}

    socketFactory(open: OpenTunnel): SocketFactory {
        const connect = this.connect.bind(this);
        return class ProxiedSocket extends NetSocket {
            protected openTunnel(port: number, ip: string, signal?: AbortSignal) {
                return connect((dial) => open(ip, port, dial), signal);
            }
        };
    }

    async connect<T>(open: (dial: ProxyDial) => Promise<T>, signal?: AbortSignal): Promise<T> {
        if (net.isIP(this.proxy.host)) return open({ signal });
        const addresses = await this.find().catch(blameProxy);
        signal?.throwIfAborted();
        let isReached = false;
        const onConnected = (address = addresses[0].address) => {
            isReached = true;
            this.experience.clear();
            this.experience.set(address, WORKED_LAST);
        };
        try {
            return await open({ addresses, onConnected, signal });
        } catch (error) {
            if (!isReached) this.failed(addresses[0]);
            throw error;
        }
    }

    async find(): Promise<net.HostAddress[]> {
        const addresses = await this.lookup.find(this.proxy.host);
        const wanted = this.prefersIpv6() ? 6 : 4;
        const rank = ({ address }: net.HostAddress) => this.experience.get(address) ?? 0;
        const isOther = ({ family }: net.HostAddress) => Number(family !== wanted);
        return [...addresses].sort((a, b) => rank(a) - rank(b) || isOther(a) - isOther(b));
    }

    forget() {
        this.lookup.forget();
    }

    private failed({ address }: net.HostAddress) {
        this.experience.set(address, ++this.failures);
        this.forget();
    }
}
