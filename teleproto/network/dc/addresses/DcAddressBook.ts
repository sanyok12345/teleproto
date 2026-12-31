import type bigInt from "big-integer";
import type { Api } from "../../../tl";
import { crypto, net } from "../../../platform";
import { toNativeBigInt } from "../../../platform/bigInt";
import { AddressHealth } from "./AddressHealth";
import {
    DC_PORT,
    PROD_DC_IPV4,
    PROD_DC_IPV6,
    SECOND_PROD_DC2_IPV4,
    TEST_DC_IPV4,
    TEST_DC_IPV6,
    isTestDcAddress,
    webSocketDcAddress,
    type DcAddress,
} from "./builtInAddresses";
import { configAddresses } from "./configAddresses";

const PORTS = [DC_PORT, 80, 5222];

export interface DcAddressBookOptions {
    testServers: boolean;
    webSocket: boolean;
    proxied: boolean;
    ipv6: () => boolean;
    obfuscated?: boolean;
    accountId?: () => bigInt.BigInteger | undefined;
}

export interface PickedAddress {
    address: DcAddress;
    health: AddressHealth;
    needsCheck: boolean;
}

export interface Wish {
    first?: DcAddress;
    isOwn?: boolean;
    isLast?: boolean;
}

type Endpoint = Pick<DcAddress, "ipAddress" | "port">;

const isIpv6 = ({ ipAddress }: Endpoint) => ipAddress.includes(":");
const isIpv4 = (address: Endpoint) => !isIpv6(address);

function keyOf({ ipAddress, port }: Endpoint): string {
    const [address] = ipAddress.split("%");
    return `${net.isIP(address) === 6 ? new URL(`http://[${address}]`).hostname : ipAddress}:${port}`;
}

function isSame(one: Endpoint, other: Endpoint): boolean {
    return keyOf(one) === keyOf(other);
}

function prefer<T>(items: T[], passes: (item: T) => unknown): T[] {
    const passing = items.filter(passes);
    return passing.length ? passing : items;
}

function shuffledProdDc2(): string[] {
    const addresses = [PROD_DC_IPV4[2], SECOND_PROD_DC2_IPV4];
    return crypto.randomInt(2) ? addresses.reverse() : addresses;
}

export class DcAddressBook {
    private options: Api.TypeDcOption[] = [];
    private prodDc2 = shuffledProdDc2();
    private readonly health = new Map<string, AddressHealth>();

    constructor(private readonly env: DcAddressBookOptions) {}

    get hasConfig() {
        return this.options.length > 0;
    }

    setOptions(options: Api.TypeDcOption[]) {
        this.options = options;
        this.prodDc2 = shuffledProdDc2();
    }

    isCdn(dcId: number): boolean {
        return this.options.some((option) => option.id === dcId && option.cdn);
    }

    pick(dcId: number, media = false, { first, isOwn, isLast }: Wish = {}): PickedAddress {
        const addresses = this.candidates(dcId, media);
        const wished = first?.id === dcId ? first : undefined;
        const isKnown = !!wished && addresses.some((address) => isSame(address, wished));
        if (wished && !(isKnown && this.hasConfig)) addresses.unshift(wished);
        const comesFirst = !!wished && (isOwn || !isKnown) && this.healthOf(wished).mayComeFirst;
        const main = isLast || comesFirst ? wished ?? this.seed(dcId) : undefined;
        const address = (main && addresses.find((address) => isSame(address, main))) ?? this.best(dcId, addresses);
        const health = this.healthOf(address);
        return { address, health, needsCheck: !health.isGood || addresses.some((address) => this.healthOf(address).failedRecently) };
    }

    resolve(dcId: number, media = false): DcAddress {
        return this.best(dcId, prefer(this.candidates(dcId, media), ({ secret }) => !secret));
    }

    needsSecret(address: Endpoint): boolean {
        return this.options.some((option) => !!option.secret?.length && isSame(option, address));
    }

    seed(dcId: number, ipv6 = this.env.ipv6()): DcAddress | undefined {
        const { testServers, webSocket } = this.env;
        const table = testServers ? (ipv6 ? TEST_DC_IPV6 : TEST_DC_IPV4) : ipv6 ? PROD_DC_IPV6 : PROD_DC_IPV4;
        const ipAddress = webSocket ? webSocketDcAddress(dcId) : table[dcId];
        return ipAddress ? { id: dcId, ipAddress, port: DC_PORT } : undefined;
    }

    lookup(dcId: number, media = false): DcAddress | undefined {
        return this.env.webSocket || this.fromConfig(dcId).length ? this.resolve(dcId, media) : undefined;
    }

    private best(dcId: number, addresses: DcAddress[]): DcAddress {
        if (!addresses.length) throw new Error(`Cannot find the DC with the ID of ${dcId}`);
        return addresses.reduce((best, other) => (this.healthOf(other).isBetterThan(this.healthOf(best)) ? other : best));
    }

    private get isAtBuiltInServers(): boolean {
        return this.options.some(({ ipAddress }) => isTestDcAddress(ipAddress) === this.env.testServers);
    }

    private healthOf(address: Endpoint): AddressHealth {
        const key = keyOf(address);
        let health = this.health.get(key);
        if (!health) this.health.set(key, (health = new AddressHealth()));
        return health;
    }

    private candidates(dcId: number, media: boolean): DcAddress[] {
        const named = this.fromConfig(dcId).filter(({ mediaOnly }) => media || !mediaOnly);
        const known = named.length && !this.isAtBuiltInServers ? named : [...named, ...this.builtIn(dcId)];
        const usable = this.env.ipv6()
            ? this.whileReachable(isIpv6, this.forRoute(known, false))
            : this.whileReachable(isIpv4, this.forRoute(known, this.env.proxied));
        return this.preferFileServers(usable);
    }

    private preferFileServers(usable: DcAddress[]): DcAddress[] {
        const fileServers = usable.filter(({ mediaOnly }) => mediaOnly);
        const isAnyReachable = fileServers.some((address) => this.healthOf(address).mayComeFirst);
        return isAnyReachable ? fileServers : usable;
    }

    private forRoute(known: DcAddress[], proxied: boolean): DcAddress[] {
        const forProxies = known.filter((address) => address.forProxies);
        if (!proxied) return prefer(known, (address) => !address.forProxies);
        return forProxies.length ? forProxies : prefer(known, isIpv4);
    }

    private whileReachable(isWanted: (address: DcAddress) => boolean, usable: DcAddress[]): DcAddress[] {
        const wanted = usable.filter(isWanted);
        return wanted.every((address) => this.healthOf(address).hasFailed) ? usable : wanted;
    }

    private fromConfig(dcId: number): DcAddress[] {
        if (this.env.webSocket) return [];
        const isCdn = this.isCdn(dcId);
        const options = this.options.filter((option) => option.id === dcId && !!option.cdn === isCdn);
        return configAddresses(options, !!this.env.obfuscated, toNativeBigInt(this.env.accountId?.() ?? 0));
    }

    private builtIn(dcId: number): DcAddress[] {
        const ipv4 = this.seed(dcId, false);
        const ipv6 = this.seed(dcId, true);
        if (!ipv4 || !ipv6 || this.env.webSocket) return ipv4 ? [ipv4] : [];
        const ipv4s = ipv4.ipAddress === PROD_DC_IPV4[2] ? this.prodDc2 : [ipv4.ipAddress];
        return [
            ...PORTS.flatMap((port) => ipv4s.map((ipAddress) => ({ id: dcId, ipAddress, port }))),
            ...PORTS.map((port) => ({ ...ipv6, port })),
        ];
    }
}
