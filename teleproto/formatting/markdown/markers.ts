import { findEntities } from "../detect";
import type { FormattedText } from "../model";
import { entityEnd } from "../rules";
import type { Span } from "./parts";

export type MarkerChar = "_" | "*" | "~" | "|";

export interface Marker {
    readonly char: MarkerChar;
    readonly at: number;
    readonly part: Span;
    readonly opens: boolean;
    readonly closes: boolean;
}

interface Borders {
    readonly all: Set<number>;
    readonly openingOnly: Set<number>;
    readonly closingOnly: Set<number>;
}

const DOUBLE_MARKER = /([_*~|])\1/;
const WORDLIKE = new Set(["mention", "hashtag", "botCommand", "cashtag", "phone", "bankCard", "tonAddress"]);

export function hasMarkers(text: string): boolean {
    return DOUBLE_MARKER.test(text);
}

function isMarker(char: string): char is MarkerChar {
    return char === "_" || char === "*" || char === "~" || char === "|";
}

function addWord({ all }: Borders, { begin, end }: Span): void {
    for (let i = begin; i <= end; i++) all.add(i);
}

function addUrl({ all, openingOnly, closingOnly }: Borders, text: string, url: Span): void {
    let { begin, end } = url;
    while (begin < end && isMarker(text[begin])) openingOnly.add(begin++);
    while (begin < end && isMarker(text[end - 1])) closingOnly.add(--end);
    for (let i = begin + 1; i < end; i++) all.add(i);
}

function addFound(borders: Borders, text: string, part: Span): void {
    for (const { type, offset, length } of findEntities(text.slice(part.begin, part.end), { mediaTimestamps: false })) {
        const begin = part.begin + offset;
        const found = { begin, end: begin + length };
        if (type === "url" || type === "email") addUrl(borders, text, found);
        else addWord(borders, found);
    }
}

function findBorders({ text, entities }: FormattedText, parts: readonly Span[]): Borders {
    const borders: Borders = { all: new Set(), openingOnly: new Set(), closingOnly: new Set() };
    for (const entity of entities) {
        const [begin, end] = [entity.offset, entityEnd(entity)];
        if (WORDLIKE.has(entity.type)) addWord(borders, { begin, end });
        else borders.all.add(begin).add(end);
    }
    for (const part of parts) addFound(borders, text, part);
    return borders;
}

function findMarkersIn(text: string, part: Span, { all, openingOnly, closingOnly }: Borders): Marker[] {
    const markers: Marker[] = [];
    for (let at = part.begin; at + 1 < part.end; at++) {
        const char = text[at];
        if (!isMarker(char) || text[at + 1] !== char || all.has(at + 1)) continue;
        let end = at + 2;
        while (end < part.end && text[end] === char && !all.has(end)) end++;
        if (end === at + 2) markers.push({ char, at, part, opens: !closingOnly.has(at), closes: !openingOnly.has(at) });
        at = end - 1;
    }
    return markers;
}

export function findMarkers(source: FormattedText, parts: readonly Span[]): Marker[][] {
    const marked = parts.filter(({ begin, end }) => hasMarkers(source.text.slice(begin, end)));
    const borders = findBorders(source, marked);
    return marked.map((part) => findMarkersIn(source.text, part, borders));
}
