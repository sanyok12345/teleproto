import type { FormattedText, TextEntity } from "../model";
import { fixEntities, removeEmptyEntities } from "../normalize/nesting";
import { renderableEntities } from "../normalize/renderable";
import { entityEnd, isPre, withRange } from "../rules";

function isLineStart(text: string, offset: number): boolean {
    return offset === 0 || text[offset - 1] === "\n";
}

function lineEnd(text: string, offset: number): number {
    if (offset === text.length || isLineStart(text, offset)) return offset;
    const newline = text.indexOf("\n", offset);
    return newline < 0 ? text.length : newline + 1;
}

function joinQuotes(text: string, entities: readonly TextEntity[]): TextEntity[] {
    const result: TextEntity[] = [];
    let quote = -1;
    for (const entity of entities) {
        if (entity.type !== "blockquote") {
            result.push(entity);
            continue;
        }
        const end = lineEnd(text, entityEnd(entity));
        const previous = result[quote];
        if (previous?.type === "blockquote" && entityEnd(previous) >= entity.offset) {
            const length = Math.max(end, entityEnd(previous)) - previous.offset;
            result[quote] = { ...previous, length, collapsed: entity.collapsed };
        } else {
            quote = result.push({ ...entity, length: end - entity.offset }) - 1;
        }
    }
    return result;
}

export function fitQuotesToLines({ text, entities: input }: FormattedText): TextEntity[] {
    const usable = input.filter((entity) => entity.type !== "blockquote" || isLineStart(text, entity.offset));
    const entities = fixEntities(joinQuotes(text, renderableEntities({ text, entities: usable })));
    const quotes = entities.filter((entity) => entity.type === "blockquote");
    if (!quotes.length) return entities;
    const clamped = entities.map((entity) => {
        const end = entityEnd(entity);
        if (entity.type === "blockquote" || text[end - 1] !== "\n") return entity;
        const isBeforeQuote = isPre(entity) && quotes.some((quote) => quote.offset === end);
        const isLastInQuote = quotes.some((quote) => quote.offset <= entity.offset && entityEnd(quote) === end);
        return isBeforeQuote || isLastInQuote ? withRange(entity, entity.offset, entity.length - 1) : entity;
    });
    return fixEntities(removeEmptyEntities(clamped));
}
