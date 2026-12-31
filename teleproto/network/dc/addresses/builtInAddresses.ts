import type { Buffer } from "../../../platform";

export const DC_PORT = 443;

export const PROD_DC_IPV4: { readonly [id: number]: string } = {
    1: "149.154.175.50",
    2: "149.154.167.51",
    3: "149.154.175.100",
    4: "149.154.167.91",
    5: "149.154.171.5",
};

export const SECOND_PROD_DC2_IPV4 = "95.161.76.100";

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
    return address === SECOND_PROD_DC2_IPV4 ? false : undefined;
}

export interface DcAddress {
    id: number;
    ipAddress: string;
    port: number;
    mediaOnly?: boolean;
    /** Whether the address is meant for SOCKS proxies. */
    forProxies?: boolean;
    /** What the obfuscation of connections to this address is keyed with, in the format of an MTProxy secret. */
    secret?: Buffer;
}
