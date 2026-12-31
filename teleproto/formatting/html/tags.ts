import { FormattingError, ifValid } from "../FormattingError";
import { parseDateFormat } from "../links/dateFormat";
import { linkEntity } from "../links/entities";
import { parseInteger, toInt32 } from "../links/strings";
import type { DateFormat, PlainEntityType, TextEntity, TextRange } from "../model";

export interface TagValues {
    argument: string;
    date: number;
}

export interface StartTag extends Readonly<TagValues> {
    readonly name: string;
    readonly format?: DateFormat;
}

export interface Markup {
    readonly end: number;
    readonly text?: string;
    readonly opens?: StartTag;
    readonly closes?: string;
}

const STYLES: ReadonlyMap<string, PlainEntityType> = new Map([
    ["b", "bold"],
    ["strong", "bold"],
    ["i", "italic"],
    ["em", "italic"],
    ["u", "underline"],
    ["ins", "underline"],
    ["s", "strike"],
    ["strike", "strike"],
    ["del", "strike"],
    ["tg-spoiler", "spoiler"],
    ["span", "spoiler"],
]);

export const TAGS: ReadonlySet<string> = new Set([...STYLES.keys(), "a", "blockquote", "code", "pre", "tg-emoji", "tg-time"]);

export function applyAttribute(tag: string, name: string, value: string, into: TagValues): void {
    if (tag === "a" && name === "href") into.argument = value;
    else if (tag === "code" && name === "class" && value.startsWith("language-")) into.argument = value.slice(9);
    else if (tag === "span" && name === "class" && value.startsWith("tg-")) into.argument = value.slice(3);
    else if (tag === "tg-emoji" && name === "emoji-id") into.argument = value;
    else if (tag === "blockquote" && name === "expandable") into.argument = "1";
    else if (tag === "tg-time" && name === "unix") into.date = toInt32(value);
    else if (tag === "tg-time" && name === "format") into.argument = value;
}

export function checkTag({ name, argument }: StartTag): void {
    if (name === "tg-emoji" && !parseInteger(argument, 64)) throw new FormattingError("Invalid custom emoji identifier specified");
    if (name === "tg-time") parseDateFormat(argument);
}

export function tagEntity({ name, argument, date, format }: StartTag, range: TextRange, text: string): TextEntity | undefined {
    const { offset, length } = range;
    const type = STYLES.get(name);
    if (type) return { type, offset, length };
    switch (name) {
        case "a":
            return linkEntity(range, argument || text.slice(offset));
        case "blockquote":
            return { type: "blockquote", offset, length, collapsed: argument !== "" };
        case "tg-emoji": {
            const documentId = parseInteger(argument, 64);
            return documentId ? { type: "customEmoji", offset, length, documentId } : undefined;
        }
        case "tg-time":
        case "tg-date": {
            const dateFormat = format ?? ifValid(() => parseDateFormat(argument));
            return dateFormat && date > 0 ? { type: "formattedDate", offset, length, date, format: dateFormat } : undefined;
        }
        default:
            return undefined;
    }
}
