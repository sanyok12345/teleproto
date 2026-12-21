import { FormattingError } from "../FormattingError";
import type { TextEntity } from "../model";
import { MAX_TEXT_BYTES, entityEnd, withRange } from "../rules";
import { isHighSurrogate, isLowSurrogate, utf8Width } from "../unicode";

const CUT_BYTES = MAX_TEXT_BYTES - 4;

function isRemoved(code: number): boolean {
    return code === 0x0d || (code >= 0x2028 && code <= 0x202e) || code === 0x0333 || code === 0x033f || code === 0x030a;
}

function isReplaced(code: number): boolean {
    return code <= 0x20 && code !== 0x0a && code !== 0x0d;
}

function codePointLength(text: string, index: number): number {
    return isHighSurrogate(text.charCodeAt(index)) && isLowSurrogate(text.charCodeAt(index + 1)) ? 2 : 1;
}

export function replaceOffendingCharacters(text: string): string {
    if (!/[\u200e\u200f]{2}/.test(text)) return text;
    return text.replace(/[\u200e\u200f]{2,}/g, (run) => "\u200c".repeat(run.length - 1) + run[run.length - 1]);
}

export function cleanText(text: string): string {
    let result = "";
    let bytes = 0;
    for (let i = 0; i < text.length;) {
        const code = text.charCodeAt(i);
        const size = codePointLength(text, i);
        const piece = isReplaced(code) ? " " : isRemoved(code) ? "" : text.slice(i, i + size);
        i += size;
        if (!piece) continue;
        if (bytes >= CUT_BYTES) break;
        result += piece;
        bytes += piece.length === 2 ? 4 : utf8Width(piece.charCodeAt(0));
    }
    return replaceOffendingCharacters(result);
}

export function cleanTextWithEntities(text: string, input: readonly TextEntity[]): { text: string; entities: TextEntity[] } {
    const entities = [...input];
    const stack: { index: number; skippedBefore: number }[] = [];
    let result = "";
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
        if (isReplaced(code)) {
            result += " ";
        } else if (isRemoved(code)) {
            skipped++;
        } else {
            result += text.slice(i, i + size);
        }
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
    return { text: replaceOffendingCharacters(result), entities };
}
