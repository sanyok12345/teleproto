import type { FormattedText, TextEntity } from "../model";
import { entityEnd, isBlockquote, sortEntities, withRange } from "../rules";
import { countBefore, sortBorders, splitAt } from "./parts";

function splitText({ text, entities }: FormattedText, borders: readonly number[]): FormattedText[] {
    const pieces = sortEntities(entities.flatMap((entity) => splitAt(entity, borders)));
    const offsets = pieces.map(({ offset }) => offset);
    return borders.slice(1).map((end, i) => {
        const begin = borders[i];
        const inside = pieces.slice(countBefore(offsets, begin), countBefore(offsets, end));
        return { text: text.slice(begin, end), entities: inside.map((piece) => withRange(piece, piece.offset - begin, piece.length)) };
    });
}

function joinTexts(parts: readonly FormattedText[]): { text: string; entities: TextEntity[]; borders: number[] } {
    const entities: TextEntity[] = [];
    const borders = [0];
    let text = "";
    for (const part of parts) {
        for (const entity of part.entities) entities.push(withRange(entity, entity.offset + text.length, entity.length));
        text += part.text;
        borders.push(text.length);
    }
    return { text, entities, borders };
}

export function parseAroundQuotes({ text, entities }: FormattedText, parse: (part: FormattedText) => FormattedText): FormattedText {
    const quotes = entities.filter(isBlockquote);
    const others = entities.filter((entity) => !isBlockquote(entity));
    const borders = sortBorders([0, text.length, ...quotes.flatMap((quote) => [quote.offset, entityEnd(quote)])]);
    const parsed = joinTexts(splitText({ text, entities: others }, borders).map(parse));
    const moved = quotes.map((quote) => {
        const offset = parsed.borders[countBefore(borders, quote.offset)];
        return withRange(quote, offset, parsed.borders[countBefore(borders, entityEnd(quote))] - offset);
    });
    return { text: parsed.text, entities: sortEntities([...parsed.entities, ...moved]) };
}
