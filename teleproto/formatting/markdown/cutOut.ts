import type { FormattedText } from "../model";
import { removeEmptyEntities } from "../normalize/nesting";
import { entityEnd, sortEntities, withRange } from "../rules";
import { countBefore, type Span } from "./parts";

export function cutOut({ text, entities }: FormattedText, cuts: readonly Span[]): FormattedText {
    const begins = cuts.map(({ begin }) => begin);
    const ends = [0];
    const removed = [0];
    let left = "";
    for (const { begin, end } of cuts) {
        left += text.slice(ends[ends.length - 1], begin);
        ends.push(end);
        removed.push(end - left.length);
    }
    const shift = (offset: number) => {
        const passed = countBefore(begins, offset);
        return Math.max(offset, ends[passed]) - removed[passed];
    };
    const moved = entities.map((entity) => {
        const offset = shift(entity.offset);
        return withRange(entity, offset, shift(entityEnd(entity)) - offset);
    });
    return { text: left + text.slice(ends[ends.length - 1]), entities: sortEntities(removeEmptyEntities(moved)) };
}
