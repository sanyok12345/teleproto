import type { FormattedText, TextEntity } from "../model";
import { entityEnd, withRange } from "../rules";

export interface Span {
    readonly begin: number;
    readonly end: number;
}

export function partsBetween({ text, entities }: FormattedText, isKept: (entity: TextEntity) => boolean): Span[] {
    const parts: Span[] = [];
    let begin = 0;
    for (const entity of entities.filter(isKept)) {
        if (entity.offset > begin) parts.push({ begin, end: entity.offset });
        begin = Math.max(begin, entityEnd(entity));
    }
    if (begin < text.length) parts.push({ begin, end: text.length });
    return parts;
}

export function sortBorders(borders: Iterable<number>): number[] {
    return [...new Set(borders)].sort((a, b) => a - b);
}

export function countBefore(sorted: readonly number[], offset: number): number {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] < offset) low = middle + 1;
        else high = middle;
    }
    return low;
}

export function splitAt(entity: TextEntity, borders: readonly number[]): TextEntity[] {
    const pieces: TextEntity[] = [];
    const end = entityEnd(entity);
    let begin = entity.offset;
    for (let i = countBefore(borders, begin + 1); borders[i] < end; i++) {
        pieces.push(withRange(entity, begin, borders[i] - begin));
        begin = borders[i];
    }
    return [...pieces, withRange(entity, begin, end - begin)];
}
