import { FormattingError } from "../FormattingError";
import type { DateFormat, FormattedText, ParseOptions, TextEntity } from "../model";
import { MAX_USER_ID, sortEntities } from "../rules";
import { utf8Offset } from "../unicode";
import { parseDateFormat } from "../links/dateFormat";
import { parseInteger, toInt32, toLowerAscii } from "../links/strings";
import { linkUserId } from "../links/tgLinks";
import { checkedLink } from "../links/url";
import { NAMED_REFERENCES } from "./namedReferences";

const TAGS = new Set([
    "a",
    "b",
    "strong",
    "i",
    "em",
    "s",
    "strike",
    "del",
    "u",
    "ins",
    "tg-spoiler",
    "tg-emoji",
    "tg-time",
    "span",
    "pre",
    "code",
    "blockquote",
]);

const REFERENCES: Record<string, number> = { lt: 0x3c, gt: 0x3e, amp: 0x26, quot: 0x22 };
const NAMED_REFERENCE = /&([A-Za-z][A-Za-z0-9]*;?)/y;

interface OpenTag {
    readonly name: string;
    readonly argument: string;
    readonly date: number;
    readonly offset: number;
    readonly format?: DateFormat;
}

interface Attributes {
    argument: string;
    date: number;
}

const RESCAN_LIMIT = 64;

class TagError extends Error {
    constructor(
        message: string,
        readonly end = 0
    ) {
        super(message);
    }
}

function isSpace(char: string): boolean {
    return char === " " || char === "\t" || char === "\r" || char === "\n" || char === "\0" || char === "\v";
}

function isAlnum(char: string): boolean {
    return /^[0-9A-Za-z]$/.test(char);
}

function isSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdfff;
}

function decodeReference(text: string, pos: number): { code: number; end: number } | undefined {
    let end = pos + 1;
    let code = 0;
    if (text[end] === "#") {
        end++;
        if (text[end] === "x" || text[end] === "X") {
            end++;
            for (; /^[0-9a-fA-F]$/.test(text[end] ?? ""); end++) code = code * 16 + parseInt(text[end], 16);
        } else {
            for (; /^[0-9]$/.test(text[end] ?? ""); end++) code = code * 10 + Number(text[end]);
        }
        if (code === 0 || code >= 0x10ffff || end - pos >= 10) return undefined;
    } else {
        while (/^[A-Za-z]$/.test(text[end] ?? "")) end++;
        code = REFERENCES[text.slice(pos + 1, end)] ?? 0;
        if (!code) return undefined;
    }
    return { code, end: text[end] === ";" ? end + 1 : end };
}

function decodeNamedReference(text: string, pos: number, inAttribute: boolean): { value: string; end: number } | undefined {
    NAMED_REFERENCE.lastIndex = pos;
    const name = NAMED_REFERENCE.exec(text)?.[1];
    if (!name || (inAttribute && !name.endsWith(";"))) return undefined;
    const value = NAMED_REFERENCES.get(name);
    return value === undefined ? undefined : { value, end: pos + 1 + name.length };
}

function lenientName(source: string): string {
    const name = toLowerAscii(source);
    return name === "spoiler" ? "tg-spoiler" : name;
}

function applyAttribute(tag: string, name: string, value: string, into: Attributes): void {
    if (tag === "a" && name === "href") into.argument = value;
    else if (tag === "code" && name === "class" && value.startsWith("language-")) into.argument = value.slice(9);
    else if (tag === "span" && name === "class" && value.startsWith("tg-")) into.argument = value.slice(3);
    else if (tag === "tg-emoji" && name === "emoji-id") into.argument = value;
    else if (tag === "blockquote" && name === "expandable") into.argument = "1";
    else if (tag === "tg-time" && name === "unix") into.date = toInt32(value);
    else if (tag === "tg-time" && name === "format") into.argument = value;
}

class HtmlParser {
    private result = "";
    private pos = 0;
    private hasSurrogates = false;
    private readonly entities: TextEntity[] = [];
    private readonly codeLanguages = new Map<TextEntity, string>();
    private readonly open: OpenTag[] = [];
    private readonly lastBracket: number;
    private budget: number;

    constructor(
        private readonly source: string,
        private readonly strict: boolean
    ) {
        this.lastBracket = source.lastIndexOf(">");
        this.budget = RESCAN_LIMIT * source.length;
    }

    parse(): FormattedText {
        while (this.pos < this.source.length) {
            const char = this.source[this.pos];
            if (char === "&" && this.reference()) continue;
            if (char !== "<") {
                this.result += char;
                this.pos++;
                continue;
            }
            this.tag();
        }
        if (this.open.length && this.strict) {
            throw new FormattingError(`Can't find end tag corresponding to start tag "${this.open[this.open.length - 1].name}"`);
        }
        while (this.open.length) this.close(this.open.pop()!);
        if (this.hasSurrogates && this.strict) {
            throw new FormattingError(
                "Text contains invalid Unicode characters after decoding HTML entities, check for unmatched surrogate code units"
            );
        }
        return { text: this.result, entities: sortEntities(this.entities) };
    }

    private at(index: number): string {
        return index < this.source.length ? this.source[index] : "\0";
    }

    private bytes(index: number): number {
        return this.strict ? utf8Offset(this.source, index) : index;
    }

    private decoded(code: number): string {
        return isSurrogate(code) ? (this.strict ? String.fromCharCode(code) : "\ufffd") : String.fromCodePoint(code);
    }

    private reference(): boolean {
        const reference = decodeReference(this.source, this.pos);
        if (!reference) {
            const named = this.strict ? undefined : decodeNamedReference(this.source, this.pos, false);
            if (!named) return false;
            this.result += named.value;
            this.pos = named.end;
            return true;
        }
        if (isSurrogate(reference.code)) this.hasSurrogates = true;
        this.result += this.decoded(reference.code);
        this.pos = reference.end;
        return true;
    }

    private attributeReference(index: number): { value: string; end: number } | undefined {
        const reference = decodeReference(this.source, index);
        if (reference) return { value: this.decoded(reference.code), end: reference.end };
        return this.strict ? undefined : decodeNamedReference(this.source, index, true);
    }

    private mayStartTag(begin: number): boolean {
        let i = begin + 1;
        if (this.at(i) === "/") return this.lastBracket > i;
        while (/[A-Za-z0-9-]/.test(this.at(i))) i++;
        return i > begin + 1 && /[\s\0/>]/.test(this.at(i));
    }

    private tag(): void {
        const begin = this.pos;
        if (!this.strict && (this.budget < 0 || !this.mayStartTag(begin))) return this.lenientTag(begin);
        try {
            if (this.at(begin + 1) === "/") this.endTag(begin);
            else this.startTag(begin);
        } catch (error) {
            if (!(error instanceof TagError)) throw error;
            if (this.strict) throw new FormattingError(error.message);
            this.budget -= Math.max(0, error.end - begin);
            this.lenientTag(begin);
        }
    }

    private startTag(begin: number): void {
        let i = begin + 1;
        while (!isSpace(this.at(i)) && this.at(i) !== ">") i++;
        if (this.at(i) === "\0") throw new TagError(`Unclosed start tag at byte offset ${this.bytes(begin)}`, i);
        const name = toLowerAscii(this.source.slice(begin + 1, i));
        if (!TAGS.has(name)) throw new TagError(`Unsupported start tag "${name}" at byte offset ${this.bytes(begin)}`, i);
        const attributes: Attributes = { argument: "", date: 0 };
        while (this.at(i) !== ">") {
            while (this.at(i) !== "\0" && isSpace(this.at(i))) i++;
            if (this.at(i) === ">") break;
            const attributeBegin = i;
            while (!isSpace(this.at(i)) && !"=>/\"'".includes(this.at(i))) i++;
            const attribute = this.source.slice(attributeBegin, i);
            if (!attribute) throw new TagError(`Empty attribute name in the tag "${name}" at byte offset ${this.bytes(begin)}`, i);
            while (this.at(i) !== "\0" && isSpace(this.at(i))) i++;
            if (this.at(i) !== "=") {
                if (this.at(i) === "\0") throw new TagError(`Unclosed start tag "${name}" at byte offset ${this.bytes(begin)}`, i);
                if (name === "blockquote" && attribute === "expandable") attributes.argument = "1";
                continue;
            }
            i++;
            while (this.at(i) !== "\0" && isSpace(this.at(i))) i++;
            if (this.at(i) === "\0") throw new TagError(`Unclosed start tag "${name}" at byte offset ${this.bytes(begin)}`, i);
            let value = "";
            const quote = this.at(i);
            if (quote !== "'" && quote !== '"') {
                const tokenBegin = i;
                while (isAlnum(this.at(i)) || this.at(i) === "." || this.at(i) === "-") i++;
                value = toLowerAscii(this.source.slice(tokenBegin, i));
                if (!isSpace(this.at(i)) && this.at(i) !== ">") {
                    throw new TagError(`Unexpected end of name token at byte offset ${this.bytes(tokenBegin)}`, i);
                }
            } else {
                i++;
                while (this.at(i) !== quote && this.at(i) !== "\0") {
                    const reference = this.source[i] === "&" ? this.attributeReference(i) : undefined;
                    if (reference) {
                        value += reference.value;
                        i = reference.end;
                    } else {
                        value += this.source[i++];
                    }
                }
                if (this.at(i) === quote) i++;
            }
            if (this.at(i) === "\0") throw new TagError(`Unclosed start tag at byte offset ${this.bytes(begin)}`, i);
            applyAttribute(name, attribute, value, attributes);
        }
        if (name === "span" && attributes.argument !== "spoiler") {
            throw new TagError(`Tag "span" must have class "tg-spoiler" at byte offset ${this.bytes(begin)}`, i);
        }
        this.open.push({ name, ...attributes, offset: this.result.length });
        this.pos = i + 1;
    }

    private endTag(begin: number): void {
        if (!this.open.length) throw new TagError(`Unexpected end tag at byte offset ${this.bytes(begin)}`);
        let i = begin + 1;
        while (!isSpace(this.at(i)) && this.at(i) !== ">") i++;
        const name = toLowerAscii(this.source.slice(begin + 2, i));
        while (isSpace(this.at(i)) && this.at(i) !== "\0") i++;
        if (this.at(i) !== ">") throw new TagError(`Unclosed end tag at byte offset ${this.bytes(begin)}`);
        const top = this.open[this.open.length - 1];
        if (name && name !== top.name) {
            throw new TagError(
                `Unmatched end tag at byte offset ${this.bytes(begin)}, expected "</${top.name}>", found "</${name}>"`
            );
        }
        this.open.pop();
        this.close(top);
        this.pos = i + 1;
    }

    private reject(message: string): void {
        if (this.strict) throw new FormattingError(message);
    }

    private close(tag: OpenTag): void {
        const offset = tag.offset;
        const length = this.result.length - offset;
        if (length <= 0) return;
        const last = this.entities[this.entities.length - 1];
        const sameRange = !!last && last.offset === offset && last.length === length;
        switch (tag.name) {
            case "i":
            case "em":
                this.entities.push({ type: "italic", offset, length });
                return;
            case "b":
            case "strong":
                this.entities.push({ type: "bold", offset, length });
                return;
            case "s":
            case "strike":
            case "del":
                this.entities.push({ type: "strike", offset, length });
                return;
            case "u":
            case "ins":
                this.entities.push({ type: "underline", offset, length });
                return;
            case "tg-spoiler":
            case "span":
                this.entities.push({ type: "spoiler", offset, length });
                return;
            case "tg-emoji": {
                const documentId = parseInteger(tag.argument, 64);
                if (documentId === undefined || documentId === 0n) return this.reject("Invalid custom emoji identifier specified");
                this.entities.push({ type: "customEmoji", offset, length, documentId });
                return;
            }
            case "tg-time": {
                let format: DateFormat;
                try {
                    format = parseDateFormat(tag.argument);
                } catch (error) {
                    if (error instanceof FormattingError) return this.reject(error.message);
                    throw error;
                }
                if (tag.date > 0) this.entities.push({ type: "formattedDate", offset, length, date: tag.date, format });
                return;
            }
            case "a": {
                const link = tag.argument || this.result.slice(offset);
                const userId = linkUserId(link);
                if (userId !== undefined && userId > 0n && userId <= MAX_USER_ID) {
                    this.entities.push({ type: "mentionName", offset, length, userId });
                    return;
                }
                const url = checkedLink(link);
                if (url) this.entities.push({ type: "textUrl", offset, length, url });
                return;
            }
            case "pre": {
                const language = sameRange && last.type === "code" ? this.codeLanguages.get(last) : undefined;
                if (language) this.entities[this.entities.length - 1] = { type: "pre", offset, length, language };
                else this.entities.push({ type: "pre", offset, length, language: "" });
                return;
            }
            case "code": {
                if (sameRange && last.type === "pre" && !last.language && tag.argument) {
                    this.entities[this.entities.length - 1] = { type: "pre", offset, length, language: tag.argument };
                    return;
                }
                const code: TextEntity = { type: "code", offset, length };
                this.entities.push(code);
                if (tag.argument) this.codeLanguages.set(code, tag.argument);
                return;
            }
            case "blockquote":
                this.entities.push({ type: "blockquote", offset, length, collapsed: tag.argument !== "" });
                return;
            case "tg-date":
                if (tag.format && tag.date > 0) this.entities.push({ type: "formattedDate", offset, length, date: tag.date, format: tag.format });
        }
    }

    private literal(begin: number): void {
        this.result += "<";
        this.pos = begin + 1;
    }

    private lenientTag(begin: number): void {
        const next = this.at(begin + 1);
        if (this.source.startsWith("<!--", begin)) return this.skipComment(begin);
        if (next === "!" || next === "?") {
            const end = this.source.indexOf(">", begin + 2);
            if (end < 0) return this.literal(begin);
            this.pos = end + 1;
            return;
        }
        if (next === "/") return this.lenientEndTag(begin);
        if (!/^[A-Za-z]$/.test(next)) return this.literal(begin);
        this.lenientStartTag(begin);
    }

    private skipComment(begin: number): void {
        const body = begin + 4;
        if (this.source.startsWith(">", body)) {
            this.pos = body + 1;
            return;
        }
        if (this.source.startsWith("->", body)) {
            this.pos = body + 2;
            return;
        }
        const match = /--!?>/.exec(this.source.slice(body));
        this.pos = match ? body + match.index + match[0].length : this.source.length;
    }

    private lenientEndTag(begin: number): void {
        const match = begin < this.lastBracket ? /^<\/([^\s>]*)\s*>/.exec(this.source.slice(begin)) : null;
        if (!match) return this.literal(begin);
        this.pos = begin + match[0].length;
        const name = lenientName(match[1]);
        const index = name ? this.open.map((tag) => tag.name).lastIndexOf(name) : this.open.length - 1;
        if (index < 0) return;
        const [tag] = this.open.splice(index, 1);
        this.close(tag);
    }

    private lenientStartTag(begin: number): void {
        let i = begin + 1;
        while (/[A-Za-z0-9-]/.test(this.at(i))) i++;
        if (!/[\s/>]/.test(this.at(i))) return this.literal(begin);
        const name = lenientName(this.source.slice(begin + 1, i));
        const tag = readAttributes(this.source, i);
        if (!tag) return this.literal(begin);
        this.pos = tag.end + 1;
        if (name === "br") {
            this.result += "\n";
            return;
        }
        if (tag.selfClosing) return;
        const { attributes } = tag;
        if (name === "tg-date") {
            this.open.push({
                name,
                argument: "",
                date: toInt32(attributes.get("timestamp") ?? ""),
                offset: this.result.length,
                format: {
                    relative: attributes.has("relative"),
                    shortTime: attributes.has("short-time"),
                    longTime: attributes.has("long-time"),
                    shortDate: attributes.has("short-date"),
                    longDate: attributes.has("long-date"),
                    dayOfWeek: attributes.has("day-of-week"),
                },
            });
            return;
        }
        if (!TAGS.has(name)) return;
        const values: Attributes = { argument: "", date: 0 };
        for (const [attribute, value] of attributes) {
            if (name === "span" && attribute === "class") {
                if (value.split(/\s+/).includes("tg-spoiler")) values.argument = "spoiler";
            } else {
                applyAttribute(name, attribute, value, values);
            }
        }
        if (name === "span" && values.argument !== "spoiler") return;
        this.open.push({ name, ...values, offset: this.result.length });
    }
}

export function decodeReferences(raw: string, inAttribute = false): string {
    let value = "";
    for (let i = 0; i < raw.length; ) {
        const reference = raw[i] === "&" ? decodeReference(raw, i) : undefined;
        const named = raw[i] === "&" && !reference ? decodeNamedReference(raw, i, inAttribute) : undefined;
        if (reference) {
            value += isSurrogate(reference.code) ? "\ufffd" : String.fromCodePoint(reference.code);
            i = reference.end;
        } else if (named) {
            value += named.value;
            i = named.end;
        } else {
            value += raw[i++];
        }
    }
    return value;
}

export interface TagAttributes {
    readonly attributes: Map<string, string>;
    readonly end: number;
    readonly selfClosing: boolean;
}

export function readAttributes(source: string, start: number): TagAttributes | undefined {
    const attributes = new Map<string, string>();
    let selfClosing = false;
    for (let i = start; ; ) {
        while (i < source.length && /[\s/]/.test(source[i])) {
            selfClosing = source[i] === "/";
            i++;
        }
        if (i >= source.length || source[i] === "<") return undefined;
        if (source[i] === ">") return { attributes, end: i, selfClosing };
        selfClosing = false;
        const attributeBegin = i++;
        while (i < source.length && !/[\s/>=<]/.test(source[i])) i++;
        const name = toLowerAscii(source.slice(attributeBegin, i));
        while (i < source.length && /\s/.test(source[i])) i++;
        if (source[i] !== "=") {
            attributes.set(name, "");
            continue;
        }
        i++;
        while (i < source.length && /\s/.test(source[i])) i++;
        const quote = source[i];
        if (quote === '"' || quote === "'") {
            const end = source.indexOf(quote, i + 1);
            if (end < 0) return undefined;
            attributes.set(name, decodeReferences(source.slice(i + 1, end), true));
            i = end + 1;
        } else {
            const valueBegin = i;
            while (i < source.length && !/[\s><]/.test(source[i])) i++;
            attributes.set(name, decodeReferences(source.slice(valueBegin, i), true));
        }
    }
}

export function parseHtml(html: string, options: ParseOptions = {}): FormattedText {
    return new HtmlParser(html, options.strict ?? false).parse();
}
