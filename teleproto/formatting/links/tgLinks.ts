import { FormattingError } from "../FormattingError";
import type { DateFormat } from "../model";
import { parseDateFormat } from "./dateFormat";
import { parseInteger, splitParameter, startsWithIgnoreCase, toLowerAscii } from "./strings";

function parameters(query: string): [string, string][] {
    const hash = query.indexOf("#");
    return (hash < 0 ? query : query.slice(0, hash)).split("&").map(splitParameter);
}

function isHostEnd(url: string, host: string): boolean {
    return url.length <= host.length || "/?#".includes(url[host.length]);
}

export function linkUserId(link: string): bigint | undefined {
    if (!startsWithIgnoreCase(link, "tg:")) return undefined;
    let url = toLowerAscii(link.slice(3));
    if (url.startsWith("//")) url = url.slice(2);
    if (!url.startsWith("user") || !isHostEnd(url, "user")) return undefined;
    url = url.slice(4);
    if (url.startsWith("/")) url = url.slice(1);
    if (!url.startsWith("?")) return undefined;
    for (const [key, value] of parameters(url.slice(1))) {
        if (key === "id") return parseInteger(value, 64);
    }
    return undefined;
}

function tgUrlQuery(link: string, host: string): string {
    const prefixLength = 3 + 2 + host.length + 1;
    let lower = toLowerAscii(link.slice(0, prefixLength));
    if (!lower.startsWith("tg:")) throw new FormattingError("URL must have scheme tg");
    lower = lower.slice(3);
    let url = link.slice(3);
    if (url.startsWith("//")) {
        lower = lower.slice(2);
        url = url.slice(2);
    }
    if (!lower.startsWith(host) || !isHostEnd(url, host)) throw new FormattingError(`URL must have host "${host}"`);
    url = url.slice(host.length);
    if (url.startsWith("/")) url = url.slice(1);
    if (!url.startsWith("?")) throw new FormattingError("URL must have parameters");
    return url.slice(1);
}

export function linkCustomEmojiId(link: string): bigint {
    for (const [key, value] of parameters(tgUrlQuery(link, "emoji"))) {
        if (key !== "id") continue;
        const id = parseInteger(value, 64);
        if (id === undefined || id === 0n) throw new FormattingError("Invalid custom emoji identifier specified");
        return id;
    }
    throw new FormattingError("Custom emoji URL must have an emoji identifier");
}

export function linkFormattedDate(link: string): { date: number; format: DateFormat } {
    let date = 0;
    let format = "";
    for (const [key, value] of parameters(tgUrlQuery(link, "time"))) {
        if (key === "unix") {
            const parsed = parseInteger(value, 32);
            if (parsed === undefined || parsed <= 0n) throw new FormattingError("Invalid Unix time specified");
            date = Number(parsed);
        }
        if (key === "format") format = value;
    }
    if (!date) throw new FormattingError("URL must have the corresponding Unix time");
    return { date, format: parseDateFormat(format) };
}
