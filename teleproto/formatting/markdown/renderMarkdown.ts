import type { FormattedText, TextEntity } from "../model";
import { entityEnd, isUserEntity, sortEntities, withRange } from "../rules";
import { isHighSurrogate, isLowSurrogate } from "../unicode";
import { fixEntities, removeEmptyEntities } from "../normalize/nesting";
import { parseMarkdown } from "./parseMarkdown";

const MARKERS: Partial<Record<TextEntity["type"], string>> = { italic: "__", bold: "**", strike: "~~", spoiler: "||", code: "`" };

function isValidLanguage(language: string): boolean {
    return /^[\x21-\x7e]*$/.test(language);
}

function sameEntity(a: TextEntity, b: TextEntity): boolean {
    if (a.type !== b.type || a.offset !== b.offset || a.length !== b.length) return false;
    const left = a as unknown as Record<string, unknown>;
    const right = b as unknown as Record<string, unknown>;
    return Object.keys(left).every((key) =>
        key === "format" ? JSON.stringify(left[key]) === JSON.stringify(right[key]) : left[key] === right[key]
    );
}

function sameText(a: FormattedText, b: FormattedText): boolean {
    return a.text === b.text && a.entities.length === b.entities.length && a.entities.every((entity, i) => sameEntity(entity, b.entities[i]));
}

function opening(entity: TextEntity, next: string): string | undefined {
    if (entity.type === "textUrl") return "[";
    if (entity.type === "pre") {
        if (!isValidLanguage(entity.language)) return undefined;
        return "```" + entity.language + (next !== "\n" ? "\n" : "");
    }
    return MARKERS[entity.type];
}

function closing(entity: TextEntity): string | undefined {
    if (entity.type === "textUrl") return `](${entity.url})`;
    if (entity.type === "pre") return isValidLanguage(entity.language) ? "```" : undefined;
    return MARKERS[entity.type];
}

export function getMarkdown(input: FormattedText): FormattedText {
    const entities = input.entities;
    if (!entities.length || !entities.every(isUserEntity)) return input;
    const source = input.text;
    let text = "";
    const kept: TextEntity[] = [];
    const stack: { entity: TextEntity; addedBefore: number }[] = [];
    let current = 0;
    let added = 0;
    for (let pos = 0; pos <= source.length; pos++) {
        const continuation = pos > 0 && isLowSurrogate(source.charCodeAt(pos)) && isHighSurrogate(source.charCodeAt(pos - 1));
        if (!continuation) {
            while (stack.length && entityEnd(stack[stack.length - 1].entity) <= pos) {
                const { entity, addedBefore } = stack.pop()!;
                const marker = closing(entity);
                if (marker === undefined) {
                    kept.push(withRange(entity, entity.offset + addedBefore, entity.length + added - addedBefore));
                } else {
                    text += marker;
                    added += marker.length;
                }
            }
            while (current < entities.length && pos >= entities[current].offset) {
                const entity = entities[current++];
                const marker = opening(entity, source[pos] ?? "\0");
                if (marker !== undefined) {
                    text += marker;
                    added += marker.length;
                }
                stack.push({ entity, addedBefore: added });
            }
        }
        if (pos === source.length) break;
        text += source[pos];
    }
    const markdown = { text, entities: sortEntities(kept) };
    return sameText(parseMarkdown(markdown), input) ? markdown : input;
}

export function renderMarkdown(formatted: FormattedText): string {
    const { text } = formatted;
    const entities = fixEntities(
        removeEmptyEntities(
            formatted.entities.filter((entity) => entity.offset >= 0 && entityEnd(entity) <= text.length && isUserEntity(entity))
        )
    );
    return getMarkdown({ text, entities }).text;
}
