import { FormattingError } from "../FormattingError";
import type { TextEntity } from "../model";
import { MAX_TEXT_BYTES, entityEnd, withRange } from "../rules";
import { MAX_UNIT_BYTES, codePointLength, utf8Width } from "../unicode";

const CUT_BYTES = MAX_TEXT_BYTES - 4;
const REMOVED = /[\r\u030a\u0333\u033f\u2028-\u202e]/g;
const REPLACED = /[\0-\t\v-\x1f]/g;

function isRemoved(code: number): boolean {
    return code === 0x0d || (code >= 0x2028 && code <= 0x202e) || code === 0x0333 || code === 0x033f || code === 0x030a;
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

class EntityShifter {
    private readonly entities: TextEntity[];
    private readonly open: { index: number; skippedBefore: number }[] = [];
    private next = 0;
    private skipped = 0;
    private bytes = 0;

    constructor(
        private readonly text: string,
        entities: readonly TextEntity[]
    ) {
        this.entities = [...entities];
    }

    shift(): TextEntity[] {
        const { text } = this;
        for (let i = 0; i < text.length; ) {
            this.closeAndOpenAt(i);
            const code = text.charCodeAt(i);
            const size = codePointLength(text, i);
            if (isRemoved(code)) this.skipped++;
            this.bytes += size === 2 ? 4 : utf8Width(code);
            i += size;
        }
        this.closeAndOpenAt(text.length);
        this.checkEnd();
        return this.entities;
    }

    private closeAndOpenAt(position: number): void {
        const { entities, open, skipped, bytes } = this;
        while (open.length && position >= entityEnd(entities[open[open.length - 1].index])) {
            const { index, skippedBefore } = open.pop()!;
            const entity = entities[index];
            if (position !== entityEnd(entity)) {
                throw new FormattingError(
                    `Entity beginning at UTF-16 offset ${entity.offset} ends in a middle of a UTF-16 symbol at byte offset ${bytes}`
                );
            }
            entities[index] = withRange(entity, entity.offset - skippedBefore, entity.length - (skipped - skippedBefore));
        }
        for (; this.next < entities.length && position >= entities[this.next].offset; this.next++) {
            if (position !== entities[this.next].offset) {
                throw new FormattingError(`Entity begins in a middle of a UTF-16 symbol at byte offset ${bytes}`);
            }
            open.push({ index: this.next, skippedBefore: skipped });
        }
    }

    private checkEnd(): void {
        const { entities, open, next } = this;
        if (next !== entities.length) {
            throw new FormattingError(`Entity begins after the end of the text at UTF-16 offset ${entities[next].offset}`);
        }
        if (!open.length) return;
        const entity = entities[open[open.length - 1].index];
        throw new FormattingError(
            `Entity beginning at UTF-16 offset ${entity.offset} ends after the end of the text at UTF-16 offset ${entityEnd(entity)}`
        );
    }
}

export function cleanTextWithEntities(text: string, input: readonly TextEntity[]): { text: string; entities: TextEntity[] } {
    const entities = new EntityShifter(text, input).shift();
    return { text: replaceCharacters(text), entities };
}
