import type { Api } from "../../../tl";
import { Buffer } from "../../../platform";
import { readProxySecret } from "../../transport/MTProxyTransport";
import { DC_PORT, type DcAddress } from "./builtInAddresses";

function accountHash(ipv4: string, accountId: bigint): number {
    const value = BigInt(ipv4.split(".").reduce((number, byte) => number * 256 + Number(byte), 0)) + accountId;
    let hash = Number(BigInt.asUintN(32, value + (value >> 32n)));
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    return (hash ^ (hash >>> 16)) >>> 0;
}

function rank({ ipv6, mediaOnly, tcpoOnly, static: forProxies }: Api.TypeDcOption): number {
    return (ipv6 ? 8 : 0) + (mediaOnly ? 4 : 0) + (tcpoOnly ? 0 : 2) + (forProxies ? 1 : 0);
}

function hasUsableSecret({ secret }: Api.TypeDcOption): boolean {
    if (!secret?.length) return true;
    try {
        return !!readProxySecret(Buffer.from(secret));
    } catch {
        return false;
    }
}

function toAddress({ id, ipAddress, port, mediaOnly, secret, static: forProxies }: Api.TypeDcOption): DcAddress {
    return { id, ipAddress, port: port || DC_PORT, mediaOnly: !!mediaOnly, secret: secret?.length ? Buffer.from(secret) : undefined, forProxies };
}

export function configAddresses(options: Api.TypeDcOption[], obfuscated: boolean, accountId: bigint): DcAddress[] {
    const order = ({ ipv6, ipAddress }: Api.TypeDcOption) => (ipv6 ? 0 : accountHash(ipAddress, accountId));
    return options
        .filter((option) => (obfuscated ? hasUsableSecret(option) : !option.tcpoOnly && !option.secret?.length))
        .sort((a, b) => rank(a) - rank(b) || order(a) - order(b))
        .map(toAddress);
}
