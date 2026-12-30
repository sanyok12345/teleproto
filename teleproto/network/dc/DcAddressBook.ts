import type { Api } from "../../tl";

export const DC_PORT = 443;

export const PROD_DC_IPV4: { readonly [id: number]: string } = {
    1: "149.154.175.50",
    2: "149.154.167.51",
    3: "149.154.175.100",
    4: "149.154.167.91",
    5: "149.154.171.5",
};

export const PROD_DC_IPV6: { readonly [id: number]: string } = {
    1: "2001:0b28:f23d:f001:0000:0000:0000:000a",
    2: "2001:067c:04e8:f002:0000:0000:0000:000a",
    3: "2001:0b28:f23d:f003:0000:0000:0000:000a",
    4: "2001:067c:04e8:f004:0000:0000:0000:000a",
    5: "2001:0b28:f23f:f005:0000:0000:0000:000a",
};

export const TEST_DC_IPV4: { readonly [id: number]: string } = {
    1: "149.154.175.10",
    2: "149.154.167.40",
    3: "149.154.175.117",
};

export const TEST_DC_IPV6: { readonly [id: number]: string } = {
    1: "2001:0b28:f23d:f001:0000:0000:0000:000e",
    2: "2001:067c:04e8:f002:0000:0000:0000:000e",
    3: "2001:0b28:f23d:f003:0000:0000:0000:000e",
};

export const WEBSOCKET_DC_HOSTS: { readonly [id: number]: string } = {
    1: "pluto",
    2: "venus",
    3: "aurora",
    4: "vesta",
    5: "flora",
};

export function webSocketDcAddress(dcId: number, mediaCluster = false): string | undefined {
    const host = WEBSOCKET_DC_HOSTS[dcId];
    return host ? `${host}${mediaCluster ? "-1" : ""}.web.telegram.org` : undefined;
}

export function isTestDcAddress(address: string): boolean | undefined {
    if (Object.values(TEST_DC_IPV4).includes(address) || Object.values(TEST_DC_IPV6).includes(address)) return true;
    if (Object.values(PROD_DC_IPV4).includes(address) || Object.values(PROD_DC_IPV6).includes(address)) return false;
    return undefined;
}

export interface DcAddress {
    id: number;
    ipAddress: string;
    port: number;
    mediaOnly?: boolean;
}

export interface DcAddressBookOptions {
    testServers: boolean;
    webSocket: boolean;
    proxied: boolean;
    ipv6: () => boolean;
}

type Endpoint = Pick<DcAddress, "ipAddress" | "port">;

export class DcAddressBook {
    private options: Api.TypeDcOption[] = [];
    private readonly failures = new Map<string, number>();

    constructor(private readonly env: DcAddressBookOptions) { }

    get hasConfig() {
        return this.options.length > 0;
    }

    setOptions(options: Api.TypeDcOption[]) {
        this.options = options;
    }

    seed(dcId: number, ipv6 = this.env.ipv6()): DcAddress | undefined {
        if (this.env.webSocket) {
            const host = webSocketDcAddress(dcId);
            return host ? { id: dcId, ipAddress: host, port: DC_PORT } : undefined;
        }
        const table = this.env.testServers ? (ipv6 ? TEST_DC_IPV6 : TEST_DC_IPV4) : ipv6 ? PROD_DC_IPV6 : PROD_DC_IPV4;
        const ipAddress = table[dcId];
        return ipAddress ? { id: dcId, ipAddress, port: DC_PORT } : undefined;
    }

    lookup(dcId: number, media = false): DcAddress | undefined {
        if (this.env.webSocket) {
            const host = webSocketDcAddress(dcId, media);
            return host ? { id: dcId, ipAddress: host, port: DC_PORT } : undefined;
        }
        const ipv6 = this.env.ipv6();
        let candidates = this.options
            .filter((option) => option.id === dcId && !option.cdn && !option.tcpoOnly && !option.secret?.length)
            .filter((option) => media || !option.mediaOnly)
            .sort((a, b) => Number(!!a.ipv6 !== ipv6) - Number(!!b.ipv6 !== ipv6));
        if (media && candidates.some((option) => option.mediaOnly)) candidates = candidates.filter((option) => option.mediaOnly);
        if (this.env.proxied && candidates.some((option) => option.static)) candidates = candidates.filter((option) => option.static);
        if (!candidates.length) return undefined;
        const chosen = this.leastFailed(candidates);
        return { id: chosen.id, ipAddress: chosen.ipAddress, port: chosen.port || DC_PORT, mediaOnly: !!chosen.mediaOnly };
    }

    isCdn(dcId: number): boolean {
        return this.options.some((option) => option.id === dcId && option.cdn);
    }

    cdn(dcId: number): DcAddress | undefined {
        const ipv6 = this.env.ipv6();
        const candidates = this.options
            .filter((option) => option.id === dcId && option.cdn)
            .sort((a, b) => Number(!!a.ipv6 !== ipv6) - Number(!!b.ipv6 !== ipv6));
        if (!candidates.length) return undefined;
        const chosen = this.leastFailed(candidates);
        return { id: chosen.id, ipAddress: chosen.ipAddress, port: chosen.port || DC_PORT };
    }

    resolve(dcId: number, media = false): DcAddress {
        const address = this.lookup(dcId, media) ?? this.seed(dcId);
        if (!address) throw new Error(`Cannot find the DC with the ID of ${dcId}`);
        return address;
    }

    next(dcId: number, failed: string, port = DC_PORT, saved: DcAddress = { id: dcId, ipAddress: failed, port }): DcAddress {
        this.countFailure({ ipAddress: failed, port });
        if (this.env.webSocket) return this.resolve(dcId);
        const known = this.lookup(dcId);
        const others = known ? [known] : [this.seed(dcId), this.seed(dcId, false)];
        return this.leastFailed([saved, ...others].filter((address): address is DcAddress => !!address?.ipAddress));
    }

    fail(dcId: number, media: boolean): number {
        const address = this.cdn(dcId) ?? this.lookup(dcId, media) ?? this.seed(dcId);
        return address ? this.countFailure(address) : 0;
    }

    countFailure(address: Endpoint): number {
        const failures = this.failuresOf(address) + 1;
        this.failures.set(`${address.ipAddress}:${address.port || DC_PORT}`, failures);
        return failures;
    }

    private failuresOf({ ipAddress, port }: Endpoint): number {
        return this.failures.get(`${ipAddress}:${port || DC_PORT}`) ?? 0;
    }

    private leastFailed<T extends Endpoint>(addresses: T[]): T {
        return addresses.reduce((best, address) => (this.failuresOf(address) < this.failuresOf(best) ? address : best));
    }
}
