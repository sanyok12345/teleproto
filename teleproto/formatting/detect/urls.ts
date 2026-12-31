import type { TextRange } from "../model";
import { isIpv4Address } from "../links/ipAddress";
import { utf8Length } from "../unicode";
import { asciiLowerCase } from "./characters";
import { isEmailAddress } from "./emails";
import { BAD_PATH_ENDINGS, matchUrls } from "./matchUrls";
import { isCommonTld } from "./tlds";

export { isEmailAddress } from "./emails";
export { skipUrlPath } from "./matchUrls";

export interface FoundUrl {
    readonly range: TextRange;
    readonly email: boolean;
}

const PROTOCOLS = ["http://", "https://", "ftp://", "tonsite://"];
const OPENING_BRACKETS = "([{";
const CLOSING_BRACKETS = ")]}";

function isValidDomain(domain: string, hasProtocol: boolean): boolean {
    const parts = domain.split(".");
    if (parts.length === 1 || parts.some((part) => !part || part.endsWith("-") || utf8Length(part) >= 64)) return false;
    if (isIpv4Address(domain)) return true;
    if (parts.every((part) => /^[0-9]+$/.test(part))) return false;
    const tld = parts[parts.length - 1];
    if (Array.from(tld).length <= 1) return false;
    if (tld.startsWith("xn--")) {
        if (utf8Length(tld) <= 5 || !/^[0-9A-Za-z]*$/.test(tld.slice(4))) return false;
    } else if (tld.includes("_") || tld.includes("-") || (!hasProtocol && !isCommonTld(tld))) {
        return false;
    }
    return !parts[parts.length - 2].includes("_");
}

function balancedPathLength(path: string): number {
    const depth = [0, 0, 0];
    let length = 0;
    for (; length < path.length; length++) {
        const opening = OPENING_BRACKETS.indexOf(path[length]);
        const closing = CLOSING_BRACKETS.indexOf(path[length]);
        if (opening >= 0) depth[opening]++;
        if (closing >= 0 && --depth[closing] < 0) break;
    }
    while (length > 0 && BAD_PATH_ENDINGS.has(path.charCodeAt(length - 1))) length--;
    return length;
}

function fixedUrlLength(url: string): number {
    const head = asciiLowerCase(url.slice(0, 10));
    const hasProtocol = PROTOCOLS.some((protocol) => head.startsWith(protocol));
    const address = hasProtocol ? url.slice(url.indexOf(":") + 3) : url;
    const pathStart = address.search(/[/?#]/);
    const path = pathStart < 0 ? "" : address.slice(pathStart);
    let domain = address.slice(0, address.length - path.length);
    domain = domain.slice(domain.indexOf("@") + 1);
    const portStart = domain.lastIndexOf(":");
    if (portStart >= 0) domain = domain.slice(0, portStart);
    if (asciiLowerCase(domain) === "teiegram.org" || !isValidDomain(domain, hasProtocol)) return 0;
    return url.length - path.length + balancedPathLength(path);
}

export function findUrls(text: string): FoundUrl[] {
    const result: FoundUrl[] = [];
    for (const range of matchUrls(text)) {
        const url = text.slice(range.offset, range.offset + range.length);
        if (isEmailAddress(url)) {
            result.push({ range, email: true });
        } else if (url.startsWith("mailto:") && isEmailAddress(url.slice(7))) {
            result.push({ range: { offset: range.offset + 7, length: range.length - 7 }, email: true });
        } else {
            const length = fixedUrlLength(url);
            if (length > 0) result.push({ range: { offset: range.offset, length }, email: false });
        }
    }
    return result;
}
