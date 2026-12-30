import { FormattingError } from "../FormattingError";
import type { TextEntity } from "../model";
import { MAX_TEXT_BYTES, entityEnd, withRange } from "../rules";
import { MAX_UNIT_BYTES, isHighSurrogate, isLowSurrogate, utf8Width } from "../unicode";

const CUT_BYTES = MAX_TEXT_BYTES - 4;
const REMOVED = /[\r\u030a\u0333\u033f\u2028-\u202e]/g;
const REPLACED = /[\0-\t\v-\x1f]/g;

function isRemoved(code: number): boolean {
    return code === 0x0d || (code >= 0x2028 && code <= 0x202e) || code === 0x0333 || code === 0x033f || code === 0x030a;
}

function codePointLength(text: string, index: number): number {
    return isHighSurrogate(text.charCodeAt(index)) && isLowSurrogate(text.charCodeAt(index + 1)) ? 2 : 1;
}

export function replaceOffendingCharacters(text: string): string {
    if (!/[\u200e\u200f]{2}/.test(text)) return text;
    return text.replace(/[\u200e\u200f]{2,}/g, (run) => "\u200c".repeat(run.length - 1) + run[run.length - 1]);
}

function replaceCharacters(text: string): string {
    return replaceOffendingCharacters(text.replace(REMOVED, "").replace(REPLACED, " "));
}

function cutText(text: string): string {
    if (text.length * MAX_UNIT_BYTES <= CUT_BYTES) return text;
    let bytes = 0;
    let end = 0;
    while (end < text.length && bytes < CUT_BYTES) {
        const code = text.charCodeAt(end);
        const size = codePointLength(text, end);
        if (!isRemoved(code)) bytes += size === 2 ? 4 : utf8Width(code);
        end += size;
    }
    return text.slice(0, end);
}

export function cleanText(text: string): string {
    return replaceCharacters(cutText(text));
}

export function cleanTextWithEntities(text: string, input: readonly TextEntity[]): { text: string; entities: TextEntity[] } {
    const entities = [...input];
    const stack: { index: number; skippedBefore: number }[] = [];
    let next = 0;
    let skipped = 0;
    let bytes = 0;
    for (let i = 0; ;) {
        while (stack.length) {
            const top = stack[stack.length - 1];
            const entity = entities[top.index];
            const end = entityEnd(entity);
            if (i < end) break;
            if (i !== end) {
                throw new FormattingError(
                    `Entity beginning at UTF-16 offset ${entity.offset} ends in a middle of a UTF-16 symbol at byte offset ${bytes}`
                );
            }
            entities[top.index] = withRange(entity, entity.offset - top.skippedBefore, entity.length - (skipped - top.skippedBefore));
            stack.pop();
        }
        while (next < entities.length && i >= entities[next].offset) {
            if (i !== entities[next].offset) {
                throw new FormattingError(`Entity begins in a middle of a UTF-16 symbol at byte offset ${bytes}`);
            }
            stack.push({ index: next++, skippedBefore: skipped });
        }
        if (i >= text.length) break;
        const code = text.charCodeAt(i);
        const size = codePointLength(text, i);
        if (isRemoved(code)) skipped++;
        bytes += size === 2 ? 4 : utf8Width(code);
        i += size;
    }
    if (next !== entities.length) {
        throw new FormattingError(`Entity begins after the end of the text at UTF-16 offset ${entities[next].offset}`);
    }
    if (stack.length) {
        const entity = entities[stack[stack.length - 1].index];
        throw new FormattingError(
            `Entity beginning at UTF-16 offset ${entity.offset} ends after the end of the text at UTF-16 offset ${entityEnd(entity)}`
        );
    }
    return { text: replaceCharacters(text), entities };
}
