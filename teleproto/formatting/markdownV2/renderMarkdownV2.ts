import type { FormattedText, TextEntity } from "../model";
import { entityEnd, isPre, withRange } from "../rules";
import { formatDateFormat } from "../links/dateFormat";
import { fixEntities, removeEmptyEntities } from "../normalize/nesting";

const ESCAPED = new Set("_*[]()~`>#+-=|{}.!\\");

interface Markers {
    readonly open: string;
    readonly close: string;
    readonly underscore: boolean;
}

function escapeUrl(url: string): string {
    return url.replace(/[)\\]/g, (char) => `\\${char}`);
}

function markers(entity: TextEntity): Markers | undefined {
    const pair = (open: string, close: string, underscore = false): Markers => ({ open, close, underscore });
    switch (entity.type) {
        case "bold":
            return pair("*", "*");
        case "italic":
            return pair("_", "_", true);
        case "underline":
            return pair("__", "__", true);
        case "strike":
            return pair("~", "~");
        case "spoiler":
            return pair("||", "||");
        case "code":
            return pair("`", "`");
        case "pre":
            return pair("```" + (/^[^\s`]+/.exec(entity.language)?.[0] ?? "") + "\n", "```");
        case "textUrl":
            return pair("[", `](${escapeUrl(entity.url)})`);
        case "mentionName":
            return pair("[", `](tg://user?id=${entity.userId})`);
        case "customEmoji":
            return pair("![", `](tg://emoji?id=${entity.documentId})`);
        case "formattedDate": {
            const format = formatDateFormat(entity.format);
            return pair("![", `](tg://time?unix=${entity.date}${format ? `&format=${format}` : ""})`);
        }
        case "blockquote":
            return pair(">", "");
        default:
            return undefined;
    }
}

function lineEnd(text: string, offset: number): number {
    if (offset === 0 || offset === text.length || text[offset - 1] === "\n") return offset;
    const newline = text.indexOf("\n", offset);
    return newline < 0 ? text.length : newline + 1;
}

function mergeQuotes(text: string, entities: readonly TextEntity[]): TextEntity[] {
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

function prepare(text: string, input: readonly TextEntity[]): TextEntity[] {
    const lineStart = (offset: number) => offset === 0 || text[offset - 1] === "\n";
    const usable = fixEntities(
        removeEmptyEntities(
            input.filter(
                (entity) =>
                    entity.offset >= 0 &&
                    entityEnd(entity) <= text.length &&
                    markers(entity) !== undefined &&
                    (entity.type !== "blockquote" || lineStart(entity.offset))
            )
        )
    );
    const entities = fixEntities(mergeQuotes(text, usable));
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

class MarkdownV2Renderer {
    private out = "";
    private pos = 0;
    private lastUnderscore = false;
    private readonly stack: { entity: TextEntity; markers: Markers }[] = [];

    constructor(private readonly text: string) {}

    render(entities: readonly TextEntity[]): string {
        for (const entity of entities) {
            this.closeUntil(entity.offset);
            this.emitText(entity.offset);
            const entityMarkers = markers(entity)!;
            this.emitMarker(entityMarkers.open, entityMarkers.underscore);
            this.stack.push({ entity, markers: entityMarkers });
        }
        this.closeUntil(Infinity);
        this.emitText(this.text.length);
        return this.out;
    }

    private top(): TextEntity | undefined {
        return this.stack[this.stack.length - 1]?.entity;
    }

    private emitMarker(marker: string, underscore: boolean): void {
        if (underscore && this.lastUnderscore) this.out += this.top()?.type === "bold" ? "~~" : "**";
        this.out += marker;
        this.lastUnderscore = underscore;
    }

    private emitText(end: number): void {
        if (end <= this.pos) return;
        const top = this.top();
        const inCode = top?.type === "code" || top?.type === "pre";
        const quote = this.stack.find((open) => open.entity.type === "blockquote")?.entity;
        for (let i = this.pos; i < end; i++) {
            const char = this.text[i];
            if (inCode) this.out += char === "`" || char === "\\" ? `\\${char}` : char;
            else if (char === "\n") this.out += quote ? "\n>" : "\n";
            else this.out += ESCAPED.has(char) ? `\\${char}` : char;
        }
        this.pos = end;
        this.lastUnderscore = false;
    }

    private closeUntil(offset: number): void {
        while (this.stack.length && entityEnd(this.stack[this.stack.length - 1].entity) <= offset) {
            const { entity, markers: entityMarkers } = this.stack[this.stack.length - 1];
            const end = entityEnd(entity);
            if (entity.type === "blockquote") {
                const newline = this.text[end - 1] === "\n";
                this.emitText(newline ? end - 1 : end);
                this.stack.pop();
                if (entity.collapsed && (newline || end === this.text.length)) this.emitMarker("||", false);
                if (newline) {
                    this.out += "\n";
                    this.pos = end;
                    this.lastUnderscore = false;
                }
                continue;
            }
            this.emitText(end);
            this.emitMarker(entityMarkers.close, entityMarkers.underscore);
            this.stack.pop();
        }
    }
}

export function renderMarkdownV2(formatted: FormattedText): string {
    return new MarkdownV2Renderer(formatted.text).render(prepare(formatted.text, formatted.entities));
}
