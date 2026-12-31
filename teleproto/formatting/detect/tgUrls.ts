import type { TextRange } from "../model";
import { asciiLowerCase, isDomainLabelCharacter, skipForward, utf8LengthExceeds } from "./characters";
import { skipUrlPath } from "./matchUrls";

const MAX_DOMAIN_LENGTH = 253;

function hasScheme(text: string, colon: number, scheme: string): boolean {
    return colon >= scheme.length && asciiLowerCase(text.slice(colon - scheme.length, colon)) === scheme;
}

function urlStart(text: string, colon: number): number {
    if (!text.startsWith("//", colon + 1)) return -1;
    if (hasScheme(text, colon, "tg")) return colon - 2;
    if (hasScheme(text, colon, "ton")) return colon - 3;
    if (hasScheme(text, colon, "tonsite")) return colon - 3;
    return -1;
}

export function findTgUrls(text: string): TextRange[] {
    const urls: TextRange[] = [];
    let position = 0;
    while (utf8LengthExceeds(text, position, text.length, 5)) {
        const colon = text.indexOf(":", position);
        if (colon < 0) break;
        const begin = urlStart(text, colon);
        if (begin < 0) {
            position = colon + 1;
            continue;
        }
        const domainStart = colon + 3;
        position = Math.min(skipForward(text, domainStart, isDomainLabelCharacter), domainStart + MAX_DOMAIN_LENGTH);
        if (position === domainStart) continue;
        position = skipUrlPath(text, position);
        urls.push({ offset: begin, length: position - begin });
    }
    return urls;
}
