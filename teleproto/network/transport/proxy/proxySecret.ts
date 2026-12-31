import { Buffer } from "../../../platform";

export const MAX_DOMAIN_LENGTH = 182;

export interface ProxySecret {
    key: Buffer;
    padded: boolean;
    fakeTlsDomain?: Buffer;
}

export function parseProxySecret(input: string): ProxySecret {
    if (/^(?:[0-9a-f]{2})+$/i.test(input)) return readProxySecret(Buffer.from(input, "hex"));
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(input)) return readProxySecret(Buffer.from(input, "base64"));
    throw new Error("MTProxy: wrong proxy secret");
}

export function readProxySecret(raw: Buffer): ProxySecret {
    if (raw.length > 17 + MAX_DOMAIN_LENGTH) throw new Error("MTProxy: too long secret");
    if (raw.length === 16) return { key: raw, padded: false };
    if (raw.length === 17 && raw[0] === 0xdd) return { key: raw.subarray(1), padded: true };
    if (raw.length > 17 && raw[0] === 0xee) return { key: raw.subarray(1, 17), padded: true, fakeTlsDomain: raw.subarray(17) };
    throw new Error(raw.length < 16 ? "MTProxy: wrong proxy secret" : "MTProxy: unsupported proxy secret");
}
