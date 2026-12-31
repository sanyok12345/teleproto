import type { TextRange } from "../model";
import {
    asciiLowerCase,
    codePointBefore,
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

interface Domain {
    readonly begin: number;
    readonly end: number;
    readonly hasAt: boolean;
}

const AT = 0x40;
const DOT = 0x2e;
const PLUS = 0x2b;
const HYPHEN = 0x2d;
const TILDE = 0x7e;
const ZERO = 0x30;
const PATH_DELIMITERS = codePoints("\n<>\"«»");
const USER_DATA_DELIMITERS = codePoints("\n/[]{}()'`<>\"@«»");
const PREFIX_BLOCKERS = codePoints("/#@");
const MAX_PORT_DIGITS = 5;
const MAX_PORT = 65535;

export const BAD_PATH_ENDINGS = codePoints(".:;,('?!`");

function isDot(code: number): boolean {
    return code === DOT;
}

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

function isDomainSymbolOrAt(code: number): boolean {
    return code === AT || isDomainSymbol(code);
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

function domainAround(text: string, dot: number, limit: number): Domain {
    const end = skipForward(text, dot, isDomainSymbolOrAt);
    const hasAt = text.slice(dot, end).includes("@");
    const begin = skipBackward(text, dot, limit, isDomainSymbol);
    return { begin: hasAt ? skipBackward(text, begin, limit, isUserDataSymbol) : begin, end, hasAt };
}

function userDataStart(text: string, domain: Domain, limit: number): number | undefined {
    if (domain.begin === limit || text[domain.begin - 1] !== "@") return domain.begin;
    const begin = skipBackward(text, domain.begin - 1, limit, isUserDataSymbol);
    return domain.hasAt || begin === domain.begin - 1 ? undefined : begin;
}

function urlScheme(protocol: string): string | undefined {
    if (protocol.endsWith("http") && protocol !== "shttp") return "http";
    if (protocol.endsWith("https")) return "https";
    if (protocol.endsWith("ftp") && protocol !== "tftp" && protocol !== "sftp") return "ftp";
    if (protocol.endsWith("tonsite")) return "tonsite";
    return undefined;
}

function urlStart(text: string, domain: Domain, limit: number): number | undefined {
    const begin = userDataStart(text, domain, limit);
    if (begin === undefined || begin === limit) return begin;
    const protocolEnd = begin - 3;
    if (protocolEnd < limit || !text.startsWith("://", protocolEnd) || !utf8LengthExceeds(text, limit, begin, 5)) {
        const previous = codePointBefore(text, begin);
        return isWordCharacter(previous) || PREFIX_BLOCKERS.has(previous) ? undefined : begin;
    }
    const protocolBegin = skipBackward(text, protocolEnd, limit, isProtocolSymbol);
    const scheme = urlScheme(asciiLowerCase(text.slice(protocolBegin, protocolEnd)));
    return scheme === undefined ? undefined : protocolEnd - scheme.length;
}

export function matchUrls(text: string): TextRange[] {
    const urls: TextRange[] = [];
    const skipPath = pathSkipper(text);
    let position = 0;
    for (let dot = text.indexOf("."); dot >= 0 && dot + 1 < text.length; dot = text.indexOf(".", position)) {
        if (text[dot + 1] === " ") {
            position = dot + 2;
            continue;
        }
        const domain = domainAround(text, dot, position);
        let end = skipPath(skipPort(text, domain.end));
        while (end > dot + 1 && text[end - 1] === ".") end--;
        const begin = urlStart(text, domain, position);
        if (begin === undefined) {
            position = text.lastIndexOf(".", end - 1) + 1;
            continue;
        }
        if (end > dot + 1) urls.push({ offset: begin, length: end - begin });
        position = skipForward(text, end, isDot);
    }
    return urls;
}
