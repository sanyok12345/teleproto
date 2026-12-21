import type { FormattedText, TextEntity } from "../model";
import { entityEnd, isBlockquote, isPre, sortEntities, splittableIndex, withRange } from "../rules";
import { removeEmptyEntities } from "../normalize/nesting";
import { findEntities } from "../detect";
import { parseTextUrls } from "./textUrls";

const MARKUP = "_*~|";
const MARKUP_TYPES = { _: "italic", "*": "bold", "~": "strike", "|": "spoiler" } as const;
const WORDLIKE = new Set(["mention", "hashtag", "botCommand", "cashtag", "phone", "bankCard", "tonAddress"]);

function isMarkup(char: string | undefined): char is keyof typeof MARKUP_TYPES {
    return char !== undefined && char.length === 1 && MARKUP.includes(char);
}

function findSplittable(text: string, entities: readonly TextEntity[]): TextEntity[] {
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

    const result: TextEntity[] = [];
    const starts = [0, 0, 0, 0, 0];
    for (let i = 0; i + 1 < text.length; i++) {
        const char = text[i];
        const position = i + 1;
        if (!isMarkup(char) || text[i + 1] !== char || unallowed.has(position + 1)) continue;
        let j = i + 2;
        while (j !== text.length && text[j] === char && !unallowed.has(position + j - i)) j++;
        if (j === i + 2) {
            const type = MARKUP_TYPES[char];
            const index = splittableIndex(type);
            if (starts[index] !== 0) {
                if (!openingOnly.has(position)) {
                    const length = position - starts[index] - 1;
                    if (length > 0) result.push({ type, offset: starts[index], length });
                    starts[index] = 0;
                }
            } else if (!closingOnly.has(position)) {
                starts[index] = position + 1;
            }
        }
        i = j - 1;
    }
    return result;
}

function upperBound(sorted: readonly number[], value: number): number {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] <= value) low = middle + 1;
        else high = middle;
    }
    return low;
}

function parseWithoutPre(source: string, input: readonly TextEntity[]): FormattedText {
    let text = source;
    let entities: readonly TextEntity[] = input;
    if (text.includes("[")) ({ text, entities } = parseTextUrls(text, entities));
    let hasMarkup = false;
    for (let i = 0; i + 1 < text.length && !hasMarkup; i++) hasMarkup = isMarkup(text[i]) && text[i] === text[i + 1];
    if (!hasMarkup) return { text, entities: sortEntities([...entities]) };

    const found = findSplittable(text, entities);
    const removed = found.flatMap((entity) => [entity.offset - 1, entityEnd(entity) + 1]).sort((a, b) => a - b);
    let result = "";
    let next = 0;
    for (let i = 0; i < text.length; i++) {
        if (next < removed.length && i + 1 === removed[next]) {
            i++;
            next++;
        } else {
            result += text[i];
        }
    }
    const shifted = [...entities, ...found].map((entity) => {
        const before = upperBound(removed, entity.offset);
        const inside = upperBound(removed, entityEnd(entity)) - before;
        return withRange(entity, entity.offset - 2 * before, entity.length - 2 * inside);
    });
    return { text: result, entities: sortEntities(removeEmptyEntities(shifted)) };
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

function parseWithoutBlockquote(input: FormattedText): FormattedText {
    const formatted = input.text.includes("`") ? parsePre(input.text, input.entities) : input;
    if (!formatted.entities.some(isPre)) return parseWithoutPre(formatted.text, formatted.entities);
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

export function parseMarkdown(input: FormattedText): FormattedText {
    if (!input.entities.some(isBlockquote)) return parseWithoutBlockquote(input);
    const parser = new PartParser(input.text, parseWithoutBlockquote);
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
