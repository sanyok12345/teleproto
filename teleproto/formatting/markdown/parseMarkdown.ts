import type { FormattedText, ParseOptions, TextEntity } from "../model";
import { entityEnd, isBlockquote, isPre, sortEntities, withRange } from "../rules";
import { removeEmptyEntities } from "../normalize/nesting";
import { findEntities } from "../detect";
import { parseTextUrls } from "./textUrls";

const MARKUP = "_*~|";
const MARKUP_TYPES = { _: "italic", "*": "bold", "~": "strike", "|": "spoiler" } as const;
const MARKUP_CHARS = Object.keys(MARKUP_TYPES) as MarkupChar[];
const WORDLIKE = new Set(["mention", "hashtag", "botCommand", "cashtag", "phone", "bankCard", "tonAddress"]);

type MarkupChar = keyof typeof MARKUP_TYPES;

interface Marker {
    readonly char: MarkupChar;
    readonly part: number;
    readonly at: number;
    readonly opens: boolean;
    readonly closes: boolean;
}

interface PartMarker extends Marker {
    readonly spaceBefore: boolean;
    readonly spaceAfter: boolean;
}

type Pair<T extends Marker> = readonly [open: T, close: T];

function isMarkup(char: string | undefined): char is MarkupChar {
    return char !== undefined && char.length === 1 && MARKUP.includes(char);
}

function hasMarkup(text: string): boolean {
    for (let i = 0; i + 1 < text.length; i++) {
        if (isMarkup(text[i]) && text[i] === text[i + 1]) return true;
    }
    return false;
}

function findMarkers(text: string, entities: readonly TextEntity[], part = 0): Marker[] {
    const unallowed = new Set<number>();
    for (const entity of entities) {
        unallowed.add(entity.offset + 1);
        unallowed.add(entityEnd(entity) + 1);
        if (WORDLIKE.has(entity.type)) {
            for (let i = 1; i < entity.length; i++) unallowed.add(entity.offset + i + 1);
        }
    }
    const openingOnly = new Set<number>();
    const closingOnly = new Set<number>();
    for (const entity of findEntities(text, { botCommands: true, mediaTimestamps: false })) {
        if (entity.type !== "email" && entity.type !== "url") {
            for (let i = 0; i <= entity.length; i++) unallowed.add(entity.offset + i + 1);
            continue;
        }
        const entityText = text.slice(entity.offset, entityEnd(entity));
        let prefix = 0;
        while (prefix < entity.length && isMarkup(entityText[prefix])) {
            openingOnly.add(entity.offset + prefix + 1);
            prefix++;
        }
        let suffix = 0;
        while (prefix + suffix < entity.length && isMarkup(entityText[entityText.length - suffix - 1])) {
            suffix++;
            closingOnly.add(entityEnd(entity) - suffix + 1);
        }
        for (let i = prefix + 1; i < entity.length - suffix; i++) unallowed.add(entity.offset + i + 1);
    }

    const markers: Marker[] = [];
    for (let i = 0; i + 1 < text.length; i++) {
        const char = text[i];
        const position = i + 1;
        if (!isMarkup(char) || text[i + 1] !== char || unallowed.has(position + 1)) continue;
        let j = i + 2;
        while (j !== text.length && text[j] === char && !unallowed.has(position + j - i)) j++;
        if (j === i + 2) markers.push({ char, part, at: i, opens: !closingOnly.has(position), closes: !openingOnly.has(position) });
        i = j - 1;
    }
    return markers;
}

function pairMarkers<T extends Marker>(markers: readonly T[]): { pairs: Pair<T>[]; unpaired: boolean } {
    const pairs: Pair<T>[] = [];
    const open = new Map<MarkupChar, T>();
    for (const marker of markers) {
        const start = open.get(marker.char);
        if (!start) {
            if (marker.opens) open.set(marker.char, marker);
        } else if (marker.closes) {
            if (start.part !== marker.part || marker.at > start.at + 2) pairs.push([start, marker]);
            open.delete(marker.char);
        }
    }
    return { pairs, unpaired: open.size > 0 };
}

function lowerBound(sorted: readonly number[], value: number): number {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] < value) low = middle + 1;
        else high = middle;
    }
    return low;
}

function cutMarkers(text: string, markers: readonly Marker[]): { text: string; shift: (offset: number) => number } {
    const cuts = markers.map((marker) => marker.at).sort((a, b) => a - b);
    let result = "";
    let pos = 0;
    for (const at of cuts) {
        result += text.slice(pos, at);
        pos = at + 2;
    }
    return { text: result + text.slice(pos), shift: (offset) => offset - 2 * lowerBound(cuts, offset) };
}

function shiftEntity(entity: TextEntity, shift: (offset: number) => number): TextEntity {
    const offset = shift(entity.offset);
    return withRange(entity, offset, shift(entityEnd(entity)) - offset);
}

function parseLinks(text: string, entities: readonly TextEntity[]): FormattedText {
    return text.includes("[") ? parseTextUrls(text, entities) : { text, entities };
}

function parseWithoutPre(source: string, input: readonly TextEntity[]): FormattedText {
    const { text, entities } = parseLinks(source, input);
    if (!hasMarkup(text)) return { text, entities: sortEntities([...entities]) };
    const { pairs } = pairMarkers(findMarkers(text, entities));
    const cut = cutMarkers(text, pairs.flat());
    const styles = pairs.map(([open, close]): TextEntity => {
        const offset = cut.shift(open.at + 2);
        return { type: MARKUP_TYPES[open.char], offset, length: cut.shift(close.at) - offset };
    });
    return {
        text: cut.text,
        entities: sortEntities(removeEmptyEntities([...entities.map((entity) => shiftEntity(entity, cut.shift)), ...styles])),
    };
}

function parsePlainPre(text: string): FormattedText {
    let result = "";
    const entities: TextEntity[] = [];
    for (let i = 0; i < text.length; i++) {
        if (text[i] !== "`") {
            result += text[i];
            continue;
        }
        let j = i + 1;
        while (j < text.length && text[j] === "`") j++;
        const ticks = j - i;
        let found = false;
        if (ticks === 1 || ticks === 3) {
            let length = 0;
            for (let endBegin = j; endBegin < text.length; endBegin++) {
                if (text[endBegin] !== "`") {
                    length++;
                    continue;
                }
                let endEnd = endBegin + 1;
                while (endEnd < text.length && text[endEnd] === "`") endEnd++;
                if (endEnd - endBegin !== ticks) {
                    length += endEnd - endBegin;
                    endBegin = endEnd - 1;
                    continue;
                }
                let begin = j;
                let language = "";
                if (ticks === 3) {
                    let languageEnd = j;
                    while (languageEnd < endBegin - 1 && text.charCodeAt(languageEnd) >= 33 && text.charCodeAt(languageEnd) <= 126) {
                        languageEnd++;
                    }
                    if (languageEnd < endBegin - 1 && text[languageEnd] === "\n") {
                        language = text.slice(begin, languageEnd);
                        begin = languageEnd + 1;
                        length -= begin - j;
                    }
                }
                const offset = result.length;
                entities.push(ticks === 3 ? { type: "pre", offset, length, language } : { type: "code", offset, length });
                result += text.slice(begin, endBegin);
                i = endEnd - 1;
                found = true;
                break;
            }
        }
        if (found) continue;
        result += text.slice(i, j);
        i = j - 1;
    }
    return { text: result, entities };
}

function parsePre(source: string, input: readonly TextEntity[]): FormattedText {
    let text = source;
    let resultText = "";
    const resultEntities: TextEntity[] = [];
    let partBegin = 0;
    let maxEnd = 0;
    let skipped = 0;

    const addPart = (partEnd: number) => {
        if (maxEnd !== partBegin) {
            const kept = text.slice(0, maxEnd - partBegin);
            text = text.slice(kept.length);
            resultText += kept;
        }
        if (partEnd !== maxEnd) {
            const parsed = text.slice(0, partEnd - maxEnd);
            text = text.slice(parsed.length);
            if (!parsed.includes("`")) {
                resultText += parsed;
            } else {
                const part = parsePlainPre(parsed);
                skipped += parsed.length - part.text.length;
                const base = resultText.length;
                resultEntities.push(...part.entities.map((entity) => withRange(entity, entity.offset + base, entity.length)));
                resultText += part.text;
            }
        }
        partBegin = partEnd;
    };

    for (const entity of input) {
        if (entity.offset > maxEnd) addPart(entity.offset);
        maxEnd = Math.max(maxEnd, entityEnd(entity));
        resultEntities.push(withRange(entity, entity.offset - skipped, entity.length));
    }
    addPart(partBegin + text.length);
    return { text: resultText, entities: resultEntities };
}

class PartParser {
    private resultText = "";
    private readonly resultEntities: TextEntity[] = [];
    private partEntities: TextEntity[] = [];
    private partBegin = 0;
    private left: string;

    constructor(
        text: string,
        private readonly parse: (part: FormattedText) => FormattedText
    ) {
        this.left = text;
    }

    get length(): number {
        return this.resultText.length;
    }

    get begin(): number {
        return this.partBegin;
    }

    take(entity: TextEntity): void {
        this.partEntities.push(withRange(entity, entity.offset - this.partBegin, entity.length));
    }

    addPart(partEnd: number): void {
        const partText = this.left.slice(0, partEnd - this.partBegin);
        this.left = this.left.slice(partText.length);
        const part = this.parse({ text: partText, entities: this.partEntities });
        this.partEntities = [];
        const base = this.resultText.length;
        this.resultEntities.push(...part.entities.map((entity) => withRange(entity, entity.offset + base, entity.length)));
        this.resultText += part.text;
        this.partBegin = partEnd;
    }

    keep(entity: TextEntity): void {
        const partText = this.left.slice(0, entity.length);
        this.left = this.left.slice(partText.length);
        this.resultEntities.push(withRange(entity, this.resultText.length, entity.length));
        this.resultText += partText;
        this.partBegin = entityEnd(entity);
    }

    push(entity: TextEntity): number {
        return this.resultEntities.push(entity) - 1;
    }

    replace(index: number, entity: TextEntity): void {
        this.resultEntities[index] = entity;
    }

    finish(): FormattedText {
        this.addPart(this.partBegin + this.left.length);
        return { text: this.resultText, entities: this.resultEntities };
    }
}

function groupByPart<T extends Marker>(markers: readonly T[], parts: number): T[][] {
    const groups = Array.from({ length: parts }, (): T[] => []);
    for (const marker of markers) groups[marker.part].push(marker);
    return groups;
}

function pairAcrossParts(parts: readonly PartMarker[][]): Pair<PartMarker>[] {
    const flanked = parts.map((markers) => markers.filter((marker) => !marker.spaceBefore || !marker.spaceAfter));
    const unpaired = [...parts.keys()].filter((part) => pairMarkers(flanked[part]).unpaired);
    const joined: Pair<PartMarker>[] = [];
    const covered = new Set<number>();
    for (let i = 0; i + 1 < unpaired.length; i++) {
        const [first, last] = [unpaired[i], unpaired[i + 1]];
        const region = pairMarkers(flanked.slice(first, last + 1).flat());
        if (region.unpaired || region.pairs.some(([open, close]) => open.part !== close.part && (open.spaceAfter || close.spaceBefore))) {
            continue;
        }
        joined.push(...region.pairs);
        for (let part = first; part <= last; part++) covered.add(part);
        i++;
    }
    if (!covered.size) return [];
    return [...joined, ...parts.flatMap((markers, part) => (covered.has(part) ? [] : pairMarkers(markers).pairs))];
}

function parseStylesAroundPre(formatted: FormattedText): FormattedText | undefined {
    const pre = formatted.entities;
    const parts = Array.from({ length: pre.length + 1 }, (_, i) =>
        parseLinks(formatted.text.slice(i ? entityEnd(pre[i - 1]) : 0, pre[i]?.offset), [])
    );
    if (parts.filter((part) => hasMarkup(part.text)).length < 2) return undefined;
    const markers = parts.flatMap(({ text, entities }, part) =>
        findMarkers(text, entities, part).map((marker): PartMarker => {
            const before = marker.at > 0 ? text[marker.at - 1] : part > 0 ? "`" : " ";
            const after = marker.at + 2 < text.length ? text[marker.at + 2] : part < pre.length ? "`" : " ";
            return { ...marker, spaceBefore: /\s/.test(before), spaceAfter: /\s/.test(after) };
        })
    );
    const styles = MARKUP_CHARS.map((char) => {
        const own = groupByPart(markers.filter((marker) => marker.char === char), parts.length);
        return { own, across: pairAcrossParts(own) };
    });
    if (!styles.some(({ across }) => across.length)) return undefined;
    const pairs = styles.flatMap(({ own, across }) => (across.length ? across : own.flatMap((part) => pairMarkers(part).pairs)));
    const cuts = groupByPart(pairs.flat(), parts.length);

    let text = "";
    const entities: TextEntity[] = [];
    const place = parts.map((part, index) => {
        const base = text.length;
        const cut = cutMarkers(part.text, cuts[index]);
        const shift = (offset: number) => base + cut.shift(offset);
        entities.push(...part.entities.map((entity) => shiftEntity(entity, shift)));
        text += cut.text;
        if (index < pre.length) {
            entities.push(withRange(pre[index], text.length, pre[index].length));
            text += formatted.text.slice(pre[index].offset, entityEnd(pre[index]));
        }
        return shift;
    });
    for (const [open, close] of pairs) {
        const offset = place[open.part](open.at + 2);
        entities.push({ type: MARKUP_TYPES[open.char], offset, length: place[close.part](close.at) - offset });
    }
    return { text, entities: sortEntities(removeEmptyEntities(entities)) };
}

function parseWithoutBlockquote(input: FormattedText, strict: boolean): FormattedText {
    const formatted = input.text.includes("`") ? parsePre(input.text, input.entities) : input;
    if (!formatted.entities.some(isPre)) return parseWithoutPre(formatted.text, formatted.entities);
    if (!strict && !input.entities.length) {
        const styled = parseStylesAroundPre(formatted);
        if (styled) return styled;
    }
    const parser = new PartParser(formatted.text, (part) => parseWithoutPre(part.text, part.entities));
    for (const entity of formatted.entities) {
        if (!isPre(entity)) {
            parser.take(entity);
            continue;
        }
        parser.addPart(entity.offset);
        parser.keep(entity);
    }
    return parser.finish();
}

export function parseMarkdown(input: FormattedText, options: ParseOptions = {}): FormattedText {
    const strict = options.strict ?? false;
    if (!input.entities.some(isBlockquote)) return parseWithoutBlockquote(input, strict);
    const parser = new PartParser(input.text, (part) => parseWithoutBlockquote(part, strict));
    const entities = input.entities;
    for (let i = 0; i < entities.length; i++) {
        const entity = entities[i];
        if (!isBlockquote(entity)) {
            parser.take(entity);
            continue;
        }
        parser.addPart(entity.offset);
        const offset = parser.length;
        const index = parser.push(withRange(entity, offset, 0));
        while (i + 1 < entities.length && entityEnd(entities[i + 1]) <= entityEnd(entity)) parser.take(entities[++i]);
        parser.addPart(entityEnd(entity));
        parser.replace(index, withRange(entity, offset, parser.length - offset));
    }
    return parser.finish();
}
