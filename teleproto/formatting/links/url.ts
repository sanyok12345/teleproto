import { FormattingError, ifValid } from "../FormattingError";
import { isWellFormed } from "../unicode";
import { formatUrl, parseUrl } from "./httpUrl";
import { startsWithIgnoreCase } from "./strings";

export { formatUrl, parseUrl } from "./httpUrl";
export type { HttpUrl, UrlProtocol } from "./httpUrl";

export interface CheckLinkOptions {
    httpOnly?: boolean;
    httpsOnly?: boolean;
}

function canonicalLink(link: string, { httpOnly = false, httpsOnly = false }: CheckLinkOptions): string {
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
    const allowedHost = scheme === "tonsite" ? /^[\w.-]*$/ : /^[\w-]*$/;
    if (!allowedHost.test(url.host)) throw new FormattingError("Unallowed characters in URL host");
    const query = url.query.startsWith("/?") ? url.query.slice(1) : url.query;
    return `${scheme}://${url.host}${query}`;
}

export function checkLink(link: string, options: CheckLinkOptions = {}): string {
    try {
        return canonicalLink(link, options);
    } catch (error) {
        if (!(error instanceof FormattingError)) throw error;
        const prefix = isWellFormed(link) ? `URL '${link}' is invalid` : "URL is invalid";
        throw new FormattingError(`${prefix}: ${error.message}`);
    }
}

export function checkedLink(link: string): string {
    return ifValid(() => canonicalLink(link, {})) ?? "";
}
