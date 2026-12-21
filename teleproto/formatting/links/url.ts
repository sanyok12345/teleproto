import { FormattingError } from "../FormattingError";
import { isWellFormed } from "../unicode";
import { parseInteger, startsWithIgnoreCase, toLowerAscii } from "./strings";

export type UrlProtocol = "http" | "https";

export interface HttpUrl {
    readonly protocol: UrlProtocol;
    readonly userinfo: string;
    readonly host: string;
    readonly isIpv6: boolean;
    readonly specifiedPort: number;
    readonly port: number;
    readonly query: string;
}

const URL_PART_SYMBOLS = new Set(".-_!$,~*'();&+=");
const HEX = /^[0-9a-fA-F]$/;
const IPV6_HOST = /^[0-9a-f:.]*$/;
const IPV6_GROUP = /^[0-9a-fA-F]{1,4}$/;
const IPV4_OCTET = /^(0|[1-9][0-9]{0,2})$/;

function indexOfAny(text: string, symbols: string, from = 0): number {
    for (let i = from; i < text.length; i++) {
        if (symbols.includes(text[i])) return i;
    }
    return text.length;
}

function isAlnum(char: string): boolean {
    return /^[0-9A-Za-z]$/.test(char);
}

function isSpace(char: string): boolean {
    return char === " " || char === "\t" || char === "\r" || char === "\n" || char === "\0" || char === "\v";
}

function isIpv4Address(text: string): boolean {
    const octets = text.split(".");
    return octets.length === 4 && octets.every((octet) => IPV4_OCTET.test(octet) && Number(octet) <= 255);
}

function isIpv6Address(text: string): boolean {
    const halves = text.split("::");
    if (halves.length > 2) return false;
    const head = halves[0] ? halves[0].split(":") : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const groups = [...head, ...tail];
    const ipv4Allowed = halves.length === 1 || tail.length > 0;
    let count = 0;
    for (let i = 0; i < groups.length; i++) {
        if (ipv4Allowed && i === groups.length - 1 && groups[i].includes(".")) {
            if (!isIpv4Address(groups[i])) return false;
            count += 2;
        } else if (IPV6_GROUP.test(groups[i])) {
            count++;
        } else {
            return false;
        }
    }
    return halves.length === 2 ? count <= 7 : count === 8;
}

function checkUrlPart(part: string, name: string, allowColon: boolean): void {
    for (let i = 0; i < part.length; i++) {
        const char = part[i];
        if (isAlnum(char) || URL_PART_SYMBOLS.has(char) || (allowColon && char === ":")) continue;
        if (char === "%") {
            if (HEX.test(part[i + 1] ?? "") && HEX.test(part[i + 2] ?? "")) {
                i += 2;
                continue;
            }
            throw new FormattingError(`Wrong percent-encoded symbol in URL ${name}`);
        }
        if (char.charCodeAt(0) >= 0x80) continue;
        throw new FormattingError(`Disallowed character in URL ${name}`);
    }
}

function encodeQuery(raw: string): string {
    let end = raw.length;
    while (end > 0 && isSpace(raw[end - 1])) end--;
    const query = raw.slice(0, end) || "/";
    let result = query[0] === "/" ? "" : "/";
    for (const char of query) {
        const code = char.charCodeAt(0);
        result += code <= 0x20 ? `%${code.toString(16).toUpperCase().padStart(2, "0")}` : char;
    }
    return result;
}

function parsePort(text: string): number {
    let digits = text;
    while (digits.length > 1 && digits[0] === "0") digits = digits.slice(1);
    const port = parseInteger(digits, 32);
    return port === undefined || port === 0n ? -1 : Number(port);
}

export function parseUrl(url: string, defaultProtocol: UrlProtocol = "http"): HttpUrl {
    const protocolEnd = indexOfAny(url, ":/?#@[]");
    let protocol = defaultProtocol;
    let rest = url;
    if (url.startsWith("://", protocolEnd)) {
        const name = toLowerAscii(url.slice(0, protocolEnd));
        if (name !== "http" && name !== "https") throw new FormattingError("Unsupported URL protocol");
        protocol = name;
        rest = url.slice(protocolEnd + 3);
    }

    const authorityEnd = indexOfAny(rest, "/?#");
    const authority = rest.slice(0, authorityEnd);
    let colon = authority.length - 1;
    while (colon > 0 && authority[colon] !== ":" && authority[colon] !== "]" && authority[colon] !== "@") colon--;
    let port = 0;
    let userinfoHost = authority;
    if (colon > 0 && authority[colon] === ":") {
        port = parsePort(authority.slice(colon + 1));
        userinfoHost = authority.slice(0, colon);
    }
    if (port < 0 || port > 65535) throw new FormattingError("Wrong port number specified in the URL");

    const at = userinfoHost.lastIndexOf("@");
    const userinfo = at < 0 ? "" : userinfoHost.slice(0, at);
    const rawHost = userinfoHost.slice(at + 1);
    const isIpv6 = rawHost.startsWith("[") && rawHost.endsWith("]");
    if (isIpv6 && (rawHost.length <= 2 || !isIpv6Address(rawHost.slice(1, -1)))) {
        throw new FormattingError("Wrong IPv6 address specified in the URL");
    }
    if (!rawHost) throw new FormattingError("URL host is empty");
    if (rawHost === ".") throw new FormattingError("Host is invalid");

    const host = toLowerAscii(rawHost);
    if (isIpv6) {
        if (!IPV6_HOST.test(host.slice(1, -1))) throw new FormattingError("Wrong IPv6 URL host");
    } else {
        checkUrlPart(host, "host", false);
        checkUrlPart(userinfo, "userinfo", true);
    }

    return {
        protocol,
        userinfo,
        host,
        isIpv6,
        specifiedPort: port,
        port: port || (protocol === "http" ? 80 : 443),
        query: encodeQuery(rest.slice(authorityEnd)),
    };
}

export function formatUrl(url: HttpUrl): string {
    const userinfo = url.userinfo ? `${url.userinfo}@` : "";
    const port = url.specifiedPort > 0 ? `:${url.specifiedPort}` : "";
    return `${url.protocol}://${userinfo}${url.host}${port}${url.query}`;
}

export interface CheckLinkOptions {
    httpOnly?: boolean;
    httpsOnly?: boolean;
}

function checkLinkImpl(link: string, { httpOnly = false, httpsOnly = false }: CheckLinkOptions): string {
    const scheme = ["tg", "ton", "tonsite"].find((name) => startsWithIgnoreCase(link, `${name}:`));
    let rest = scheme ? link.slice(scheme.length + 1) : link;
    if (scheme && rest.startsWith("//")) rest = rest.slice(2);
    const url = parseUrl(rest);
    if (httpsOnly && (url.protocol !== "https" || scheme)) throw new FormattingError("Only HTTPS links are allowed");
    if (!scheme) {
        if (!url.host.includes(".") && !url.isIpv6) throw new FormattingError("Wrong HTTP URL");
        return formatUrl(url);
    }
    if (httpOnly) throw new FormattingError("Only HTTP links are allowed");
    if (startsWithIgnoreCase(rest, "http://") || url.protocol === "https" || url.userinfo || url.specifiedPort || url.isIpv6) {
        throw new FormattingError(scheme === "tg" ? "Wrong tg URL" : "Wrong ton URL");
    }
    const query = url.query.length > 1 && url.query[1] === "?" ? url.query.slice(1) : url.query;
    for (const char of url.host) {
        if (!isAlnum(char) && char !== "-" && char !== "_" && !(scheme === "tonsite" && char === ".")) {
            throw new FormattingError("Unallowed characters in URL host");
        }
    }
    return `${scheme}://${url.host}${query}`;
}

export function checkLink(link: string, options: CheckLinkOptions = {}): string {
    try {
        return checkLinkImpl(link, options);
    } catch (error) {
        if (!(error instanceof FormattingError)) throw error;
        const prefix = isWellFormed(link) ? `URL '${link}' is invalid` : "URL is invalid";
        throw new FormattingError(`${prefix}: ${error.message}`);
    }
}

export function checkedLink(link: string): string {
    try {
        return checkLinkImpl(link, {});
    } catch (error) {
        if (error instanceof FormattingError) return "";
        throw error;
    }
}
