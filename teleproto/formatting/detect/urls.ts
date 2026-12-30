import type { TextRange } from "../model";
import { utf8Length } from "../unicode";
import {
    asciiLowerCase,
    codePointAt,
    codePointBefore,
    codePointSize,
    codePoints,
    isAsciiAlphanumeric,
    isDigit,
    isDomainLabelCharacter,
    isUrlUnicodeSymbol,
    isWordCharacter,
    skipBackward,
    skipForward,
    unicodeCategory,
    utf8LengthExceeds,
} from "./characters";
import { isCommonTld } from "./tlds";

export interface FoundUrl {
    readonly range: TextRange;
    readonly email: boolean;
}

const AT = 0x40;
const DOT = 0x2e;
const PLUS = 0x2b;
const HYPHEN = 0x2d;
const TILDE = 0x7e;
const ZERO = 0x30;
const PATH_DELIMITERS = codePoints("\n<>\"«»");
const USER_DATA_DELIMITERS = codePoints("\n/[]{}()'`<>\"@«»");
const BAD_PATH_ENDINGS = codePoints(".:;,('?!`");
const PREFIX_BLOCKERS = codePoints("/#@");
const PROTOCOLS = ["http://", "https://", "ftp://", "tonsite://"];
const OPENING_BRACKETS = "([{";
const CLOSING_BRACKETS = ")]}";
const MAX_PORT_DIGITS = 5;
const MAX_PORT = 65535;

function isPathSymbol(code: number): boolean {
    return !PATH_DELIMITERS.has(code) && isUrlUnicodeSymbol(code);
}

function isUserDataSymbol(code: number): boolean {
    return !USER_DATA_DELIMITERS.has(code) && isUrlUnicodeSymbol(code);
}

function isDomainSymbol(code: number): boolean {
    if (code < 0xc0) return code === DOT || code === TILDE || isDomainLabelCharacter(code);
    return isUrlUnicodeSymbol(code);
}

function isProtocolSymbol(code: number): boolean {
    if (code < 0x80) return isAsciiAlphanumeric(code) || code === PLUS || code === HYPHEN;
    return unicodeCategory(code) !== "separator";
}

function pathSkipper(text: string): (position: number) => number {
    let runEnd = 0;
    let urlEnd = 0;
    return (position) => {
        const first = text[position];
        if (first !== "/" && first !== "?" && first !== "#") return position;
        if (position >= runEnd) {
            runEnd = skipForward(text, position + 1, isPathSymbol);
            urlEnd = runEnd;
            while (urlEnd > position + 1 && BAD_PATH_ENDINGS.has(text.charCodeAt(urlEnd - 1))) urlEnd--;
        }
        const end = Math.max(position + 1, urlEnd);
        return first === "/" || end > position + 1 ? end : position;
    };
}

export function skipUrlPath(text: string, position: number): number {
    return pathSkipper(text)(position);
}

function skipPort(text: string, position: number): number {
    if (text[position] !== ":") return position;
    const digitsEnd = skipForward(text, position + 1, isDigit);
    const significantStart = skipForward(text, position + 1, (code) => code === ZERO);
    const port = text.slice(significantStart, digitsEnd);
    return port && port.length <= MAX_PORT_DIGITS && Number(port) <= MAX_PORT ? digitsEnd : position;
}

function urlScheme(protocol: string): string | undefined {
    if (protocol.endsWith("http") && protocol !== "shttp") return "http";
    if (protocol.endsWith("https")) return "https";
    if (protocol.endsWith("ftp") && protocol !== "tftp" && protocol !== "sftp") return "ftp";
    if (protocol.endsWith("tonsite")) return "tonsite";
    return undefined;
}

function matchUrls(text: string): TextRange[] {
    const urls: TextRange[] = [];
    const skipPath = pathSkipper(text);
    let begin = 0;
    for (;;) {
        const dot = text.indexOf(".", begin);
        if (dot < 0 || dot + 1 === text.length) return urls;
        if (text[dot + 1] === " ") {
            begin = dot + 2;
            continue;
        }

        let domainBegin = skipBackward(text, dot, begin, isDomainSymbol);
        let domainEnd = dot;
        let lastAt = -1;
        while (domainEnd < text.length) {
            const code = codePointAt(text, domainEnd);
            if (code === AT) lastAt = domainEnd;
            else if (!isDomainSymbol(code)) break;
            domainEnd += codePointSize(code);
        }
        if (lastAt >= 0) domainBegin = skipBackward(text, domainBegin, begin, isUserDataSymbol);

        let urlEnd = skipPath(skipPort(text, domainEnd));
        while (urlEnd > dot + 1 && text[urlEnd - 1] === ".") urlEnd--;

        let bad = false;
        let urlBegin = domainBegin;
        if (urlBegin > begin && text[urlBegin - 1] === "@") {
            const userDataBegin = skipBackward(text, urlBegin - 1, begin, isUserDataSymbol);
            if (lastAt >= 0 || userDataBegin === urlBegin - 1) bad = true;
            urlBegin = userDataBegin;
        }
        if (urlBegin > begin) {
            const protocolEnd = urlBegin - 3;
            if (utf8LengthExceeds(text, begin, urlBegin, 5) && protocolEnd >= begin && text.startsWith("://", protocolEnd)) {
                const protocolBegin = skipBackward(text, protocolEnd, begin, isProtocolSymbol);
                const scheme = urlScheme(asciiLowerCase(text.slice(protocolBegin, protocolEnd)));
                if (scheme) urlBegin = protocolEnd - scheme.length;
                else bad = true;
            } else {
                const previous = codePointBefore(text, urlBegin);
                if (isWordCharacter(previous) || PREFIX_BLOCKERS.has(previous)) bad = true;
            }
        }

        if (bad) {
            while (text[urlEnd - 1] !== ".") urlEnd--;
        } else {
            if (urlEnd > dot + 1) urls.push({ offset: urlBegin, length: urlEnd - urlBegin });
            while (text[urlEnd] === ".") urlEnd++;
        }
        begin = Math.max(urlEnd, dot + 1);
    }
}

function isEmailUserdata(userdata: string): boolean {
    const parts = userdata.split(/[.+]/);
    const last = parts[parts.length - 1];
    return (
        /^[0-9A-Za-z_.+-]*$/.test(userdata) &&
        parts.length < 12 &&
        parts.slice(0, -1).every((part) => part.length < 27) &&
        last.length > 0 &&
        last.length < 36
    );
}

function isEmailDomain(domain: string): boolean {
    const parts = domain.split(".");
    const tld = parts.pop()!;
    return (
        parts.length >= 1 &&
        parts.length <= 6 &&
        /^[A-Za-z]{2,8}$/.test(tld) &&
        parts.every((part) => /^[0-9A-Za-z]([0-9A-Za-z_-]{0,28}[0-9A-Za-z])?$/.test(part))
    );
}

export function isEmailAddress(text: string): boolean {
    const at = text.indexOf("@");
    return at >= 0 && isEmailUserdata(text.slice(0, at)) && isEmailDomain(text.slice(at + 1));
}

function isIpv4Octet(part: string): boolean {
    return /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255;
}

function isValidDomain(domain: string, hasProtocol: boolean): boolean {
    const parts = domain.split(".");
    if (parts.length === 1 || parts.some((part) => !part || part.endsWith("-") || utf8Length(part) >= 64)) return false;
    if (parts.length === 4 && parts.every(isIpv4Octet)) return true;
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
