import { FormattingError } from "../FormattingError";
import { isIpv6Address } from "./ipAddress";
import { parseInteger, toLowerAscii } from "./strings";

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

const URL_PARTS = /^(?:([^:/?#@[\]]*):\/\/)?([^/?#]*)([^]*)$/;
const ADDRESS_AND_PORT = /^([^]+):([^:\]@]*)$/;
const WRONG_HOST_SYMBOL = /%(?![0-9a-fA-F]{2})|[^\w%.\-!$,~*'();&+=\x80-\uffff]/;
const WRONG_USERINFO_SYMBOL = /%(?![0-9a-fA-F]{2})|[^\w%:.\-!$,~*'();&+=\x80-\uffff]/;
const DEFAULT_PORTS: Readonly<Record<UrlProtocol, number>> = { http: 80, https: 443 };
const MAX_PORT = 65535;
const SPACES = " \t\r\n\0\v";

function parseProtocol(text: string): UrlProtocol {
    const protocol = toLowerAscii(text);
    if (protocol !== "http" && protocol !== "https") throw new FormattingError("Unsupported URL protocol");
    return protocol;
}

function parsePort(text: string): number {
    const port = parseInteger(text.replace(/^0+(?=[^])/, ""), 32);
    if (port === undefined || port <= 0n || port > MAX_PORT) throw new FormattingError("Wrong port number specified in the URL");
    return Number(port);
}

function checkSymbols(part: string, name: string, wrongSymbol: RegExp): void {
    const wrong = wrongSymbol.exec(part)?.[0];
    if (wrong === "%") throw new FormattingError(`Wrong percent-encoded symbol in URL ${name}`);
    if (wrong) throw new FormattingError(`Disallowed character in URL ${name}`);
}

function checkHost(host: string): void {
    if (!host) throw new FormattingError("URL host is empty");
    if (host === ".") throw new FormattingError("Host is invalid");
    checkSymbols(host, "host", WRONG_HOST_SYMBOL);
}

function encodeQuery(raw: string): string {
    let end = raw.length;
    while (end > 0 && SPACES.includes(raw[end - 1])) end--;
    const query = raw
        .slice(0, end)
        .replace(/[\0-\x20]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
    return query.startsWith("/") ? query : `/${query}`;
}

export function parseUrl(url: string, defaultProtocol: UrlProtocol = "http"): HttpUrl {
    const [, protocolText, authority, query] = URL_PARTS.exec(url)!;
    const protocol = protocolText === undefined ? defaultProtocol : parseProtocol(protocolText);
    const [, address = authority, portText] = ADDRESS_AND_PORT.exec(authority) ?? [];
    const specifiedPort = portText === undefined ? 0 : parsePort(portText);

    const at = address.lastIndexOf("@");
    const userinfo = address.slice(0, Math.max(0, at));
    const host = toLowerAscii(address.slice(at + 1));
    const isIpv6 = host.startsWith("[") && host.endsWith("]");
    if (!isIpv6) {
        checkHost(host);
        checkSymbols(userinfo, "userinfo", WRONG_USERINFO_SYMBOL);
    } else if (!isIpv6Address(host.slice(1, -1))) {
        throw new FormattingError("Wrong IPv6 address specified in the URL");
    }
    return { protocol, userinfo, host, isIpv6, specifiedPort, port: specifiedPort || DEFAULT_PORTS[protocol], query: encodeQuery(query) };
}

export function formatUrl(url: HttpUrl): string {
    const userinfo = url.userinfo ? `${url.userinfo}@` : "";
    const port = url.specifiedPort > 0 ? `:${url.specifiedPort}` : "";
    return `${url.protocol}://${userinfo}${url.host}${port}${url.query}`;
}
