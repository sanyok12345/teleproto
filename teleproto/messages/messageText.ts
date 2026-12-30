import type { Api } from "../tl/api";

const MAX_MESSAGE_LENGTH = 4096;

export function getInnerText(text: string, entities: Api.TypeMessageEntity[]) {
    const parts: string[] = [];
    entities.forEach((entity) => parts.push(text.slice(entity.offset, entity.offset + entity.length)));
    return parts;
}

function splitEnd(text: string, start: number, limit: number): number {
    const end = start + limit;
    if (end >= text.length) return text.length;
    for (const separator of ["\n", " "]) {
        const position = text.lastIndexOf(separator, end - 1);
        if (position > start + limit / 2) return position + 1;
    }
    const symbols = "Segmenter" in Intl ? new Intl.Segmenter().segment(text.slice(start, end + 2)) : undefined;
    return start + (symbols?.containing(limit)?.index || limit);
}

function withRange(entity: Api.TypeMessageEntity, offset: number, length: number): Api.TypeMessageEntity {
    const originalArgs = { ...entity.originalArgs, offset, length };
    return Object.assign(Object.create(Object.getPrototypeOf(entity)), entity, { offset, length, originalArgs });
}

function entitiesBetween(entities: Api.TypeMessageEntity[], start: number, end: number): Api.TypeMessageEntity[] {
    const between: Api.TypeMessageEntity[] = [];
    for (const entity of entities) {
        const from = Math.max(entity.offset, start);
        const to = Math.min(entity.offset + entity.length, end);
        if (from < to) between.push(withRange(entity, from - start, to - from));
    }
    return between;
}

/**
 * Splits a message text while preserving formatting entities.
 * Useful for sending messages that exceed Telegram's character limit.
 * @param text The text to split
 * @param entities The formatting entities
 * @param limit Maximum length per chunk (default: 4096)
 * @returns Array of [text, entities] tuples
 */
export function splitText(
    text: string,
    entities: Api.TypeMessageEntity[] = [],
    limit: number = MAX_MESSAGE_LENGTH
): [string, Api.TypeMessageEntity[]][] {
    if (!(limit >= 1)) throw new RangeError("The limit of a message part must be at least 1");
    if (text.length <= limit) return [[text, entities]];
    const parts: [string, Api.TypeMessageEntity[]][] = [];
    let start = 0;
    while (start < text.length) {
        const end = splitEnd(text, start, limit);
        parts.push([text.slice(start, end), entitiesBetween(entities, start, end)]);
        start = end;
    }
    return parts;
}
