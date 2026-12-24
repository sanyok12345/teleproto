import { FormattingError } from "../FormattingError";
import type { FormattedText, ParseOptions, TextEntity } from "../model";
import { MAX_USER_ID, sortEntities } from "../rules";
import { utf8Offset } from "../unicode";
import { linkCustomEmojiId, linkFormattedDate, linkUserId } from "../links/tgLinks";
import { checkedLink } from "../links/url";

type Kind =
    | "bold"
    | "italic"
    | "code"
    | "pre"
    | "preCode"
    | "textUrl"
    | "underline"
    | "strike"
    | "spoiler"
    | "customEmoji"
    | "blockquote";

const NAMES: Record<Kind, string> = {
    bold: "Bold",
    italic: "Italic",
    code: "Code",
    pre: "Pre",
    preCode: "PreCode",
    textUrl: "TextUrl",
    underline: "Underline",
    strike: "Strikethrough",
    spoiler: "Spoiler",
    customEmoji: "CustomEmoji",
    blockquote: "BlockQuote",
};

const RESERVED = "_*[]()~`>#+-=|{}.!\n";

const WIDTHS: Record<Kind, number> = {
    bold: 1,
    italic: 1,
    code: 1,
    pre: 3,
    preCode: 3,
    textUrl: 1,
    underline: 2,
    strike: 1,
    spoiler: 2,
    customEmoji: 2,
    blockquote: 1,
};

const REPARSE_LIMIT = 64;

interface Open {
    readonly kind: Kind;
    readonly argument: string;
    readonly offset: number;
    readonly marker: number;
    readonly entities: number;
    readonly haveBlockquote: boolean;
    readonly canStartBlockquote: boolean;
}

class MarkdownError extends Error {
    constructor(
        message: string,
        readonly open: Open
    ) {
        super(message);
    }
}

function isSpace(char: string): boolean {
    return char === " " || char === "\t" || char === "\r" || char === "\n" || char === "\0" || char === "\v";
}

function isEscapable(code: number): boolean {
    return code > 0 && code <= 126;
}

class MarkdownV2Parser {
    private result = "";
    private haveBlockquote = false;
    private canStartBlockquote = true;
    private readonly entities: TextEntity[] = [];
    private readonly nested: Open[] = [];
    private readonly literals = new Set<number>();
    private pos = 0;
    private plainFrom = Infinity;
    private budget: number;

    constructor(
        private readonly source: string,
        private readonly strict: boolean
    ) {
        this.budget = REPARSE_LIMIT * source.length;
    }

    private at(index: number): string {
        return index < this.source.length ? this.source[index] : "\0";
    }

    private bytes(index: number): number {
        return this.strict ? utf8Offset(this.source, index) : index;
    }

    private unclosed(open: Open): MarkdownError {
        return new MarkdownError(`Can't find end of ${NAMES[open.kind]} entity at byte offset ${this.bytes(open.marker)}`, open);
    }

    private isLiteral(index: number): boolean {
        return index >= this.plainFrom || this.literals.has(index);
    }

    private addLiteral(char: string): void {
        this.result += char;
        if (char !== "\r") this.canStartBlockquote = false;
    }

    private rewind(failed: Open): number {
        this.budget -= this.pos - failed.marker;
        const open = this.budget < 0 ? this.nested[0] : failed;
        if (this.budget < 0) this.plainFrom = open.marker;
        for (let i = 0; i < WIDTHS[open.kind]; i++) this.literals.add(open.marker + i);
        this.nested.length = this.nested.indexOf(open);
        this.entities.length = open.entities;
        this.result = this.result.slice(0, open.offset);
        this.haveBlockquote = open.haveBlockquote;
        this.canStartBlockquote = open.canStartBlockquote;
        return open.marker;
    }

    private isEnd(i: number, top: Open | undefined): boolean {
        const c = this.source[i];
        if (!top) return false;
        if (this.haveBlockquote && c === "\n" && (i + 1 === this.source.length || this.source[i + 1] !== ">")) return true;
        switch (top.kind) {
            case "bold":
                return c === "*";
            case "italic":
                return c === "_" && this.at(i + 1) !== "_";
            case "code":
                return c === "`";
            case "pre":
            case "preCode":
                return c === "`" && this.at(i + 1) === "`" && this.at(i + 2) === "`";
            case "textUrl":
            case "customEmoji":
                return c === "]";
            case "underline":
                return c === "_" && this.at(i + 1) === "_";
            case "strike":
                return c === "~";
            case "spoiler":
                return c === "|" && this.at(i + 1) === "|";
            case "blockquote":
                return false;
        }
    }

    private begin(start: number): number | undefined {
        const { haveBlockquote } = this;
        let i = start;
        let kind: Kind | undefined;
        let argument = "";
        switch (this.source[i]) {
            case "_":
                if (this.at(i + 1) === "_") {
                    kind = "underline";
                    i++;
                } else {
                    kind = "italic";
                }
                break;
            case "*":
                kind = "bold";
                break;
            case "~":
                kind = "strike";
                break;
            case "|":
                if (this.at(i + 1) !== "|") return undefined;
                i++;
                kind = "spoiler";
                break;
            case "[":
                kind = "textUrl";
                break;
            case "`":
                if (this.at(i + 1) === "`" && this.at(i + 2) === "`") {
                    i += 3;
                    kind = "pre";
                    let languageEnd = i;
                    while (!isSpace(this.at(languageEnd)) && this.at(languageEnd) !== "`") languageEnd++;
                    if (i !== languageEnd && languageEnd < this.source.length && this.at(languageEnd) !== "`") {
                        kind = "preCode";
                        argument = this.source.slice(i, languageEnd);
                        i = languageEnd;
                    }
                    if (this.at(i) === "\n" || this.at(i) === "\r") {
                        const pair = (this.at(i + 1) === "\n" || this.at(i + 1) === "\r") && this.at(i) !== this.at(i + 1);
                        i += pair ? 2 : 1;
                    }
                    i--;
                } else {
                    kind = "code";
                }
                break;
            case "!":
                if (this.at(i + 1) !== "[") return undefined;
                i++;
                kind = "customEmoji";
                break;
            case "\n":
                this.result += "\n";
                this.canStartBlockquote = true;
                break;
            case ">":
                if (!this.canStartBlockquote) return undefined;
                if (!this.haveBlockquote) {
                    kind = "blockquote";
                    this.haveBlockquote = true;
                }
                break;
            default:
                return undefined;
        }
        if (kind) {
            this.nested.push({
                kind,
                argument,
                offset: this.result.length,
                marker: start,
                entities: this.entities.length,
                haveBlockquote,
                canStartBlockquote: this.canStartBlockquote,
            });
        }
        return i;
    }

    private readUrl(start: number, open: Open): { url: string; end: number } {
        const unclosed = () => new MarkdownError(`Can't find end of a URL at byte offset ${this.bytes(start)}`, open);
        if (this.source.indexOf(")", start) < 0) throw unclosed();
        let i = start;
        let url = "";
        while (i < this.source.length && this.source[i] !== ")") {
            if (this.source[i] === "\\" && isEscapable(this.source.charCodeAt(i + 1))) {
                url += this.source[i + 1];
                i += 2;
                continue;
            }
            url += this.source[i++];
        }
        if (this.at(i) !== ")") {
            this.pos = i;
            throw unclosed();
        }
        return { url, end: i };
    }

    private end(start: number): number {
        let i = start;
        let open = this.nested[this.nested.length - 1];
        let collapsed = false;
        if (this.source[i] === "\n" && open.kind !== "blockquote") {
            const marker =
                open.kind === "spoiler" &&
                (open.marker === i - 2 || (open.marker === i - 3 && this.result.endsWith("\r")));
            if (!marker) throw this.unclosed(open);
            this.nested.pop();
            open = this.nested[this.nested.length - 1];
            if (open.kind !== "blockquote") throw this.unclosed(open);
            collapsed = true;
        }
        const offset = open.offset;
        let entity: TextEntity | undefined;
        switch (open.kind) {
            case "bold":
            case "italic":
            case "code":
            case "strike":
                entity = { type: open.kind, offset, length: 0 };
                break;
            case "underline":
            case "spoiler":
                i++;
                entity = { type: open.kind, offset, length: 0 };
                break;
            case "pre":
            case "preCode":
                i += 2;
                entity = { type: "pre", offset, length: 0, language: open.argument };
                break;
            case "textUrl": {
                let url: string;
                if (this.at(i + 1) !== "(") {
                    url = this.result.slice(offset);
                } else {
                    const read = this.readUrl(i + 2, open);
                    url = read.url;
                    i = read.end;
                }
                const userId = linkUserId(url);
                if (userId !== undefined && userId > 0n && userId <= MAX_USER_ID) {
                    entity = { type: "mentionName", offset, length: 0, userId };
                } else {
                    const checked = checkedLink(url);
                    if (checked) entity = { type: "textUrl", offset, length: 0, url: checked };
                }
                break;
            }
            case "customEmoji": {
                if (this.at(i + 1) !== "(") {
                    throw new MarkdownError("The entity must contain a tg://emoji or tg://time URL", open);
                }
                const read = this.readUrl(i + 2, open);
                i = read.end;
                entity = this.emojiOrDate(read.url, offset, open);
                break;
            }
            case "blockquote":
                this.haveBlockquote = false;
                this.result += this.source[i];
                this.canStartBlockquote = true;
                this.entities.push({ type: "blockquote", offset, length: this.result.length - offset, collapsed });
                this.nested.pop();
                return i;
        }
        if (entity && this.result.length > offset) this.entities.push({ ...entity, length: this.result.length - offset });
        this.nested.pop();
        return i;
    }

    private emojiOrDate(url: string, offset: number, open: Open): TextEntity {
        try {
            return { type: "customEmoji", offset, length: 0, documentId: linkCustomEmojiId(url) };
        } catch (error) {
            if (!(error instanceof FormattingError)) throw error;
        }
        try {
            return { type: "formattedDate", offset, length: 0, ...linkFormattedDate(url) };
        } catch (error) {
            if (!(error instanceof FormattingError)) throw error;
            throw new MarkdownError("Invalid tg://emoji or tg://time URL specified", open);
        }
    }

    parse(): FormattedText {
        for (let start = 0; ; ) {
            try {
                return this.run(start);
            } catch (error) {
                if (!(error instanceof MarkdownError)) throw error;
                if (this.strict) throw new FormattingError(error.message);
                start = this.rewind(error.open);
            }
        }
    }

    private run(start: number): FormattedText {
        for (let i = start; i < this.source.length; i++) {
            this.pos = i;
            const c = this.source[i];
            if (c === "\\" && isEscapable(this.source.charCodeAt(i + 1))) {
                i++;
                this.result += this.source[i];
                if (this.source[i] !== "\r") this.canStartBlockquote = this.source[i] === "\n";
                continue;
            }
            const top = this.nested[this.nested.length - 1];
            const inCode = top?.kind === "code" || top?.kind === "pre" || top?.kind === "preCode";
            if (!(inCode ? "`" : RESERVED).includes(c) || this.isLiteral(i)) {
                this.addLiteral(c);
                continue;
            }
            const next = this.isEnd(i, top) ? this.end(i) : this.begin(i);
            if (next !== undefined) {
                i = next;
                continue;
            }
            if (this.strict) throw new FormattingError(`Character '${c}' is reserved and must be escaped with the preceding '\\'`);
            this.literals.add(i);
            this.addLiteral(c);
        }
        this.pos = this.source.length;
        if (this.haveBlockquote) {
            let open = this.nested[this.nested.length - 1];
            let collapsed = false;
            if (open.kind === "spoiler" && open.marker === this.source.length - 2) {
                this.nested.pop();
                open = this.nested[this.nested.length - 1];
                collapsed = true;
            }
            if (open.kind === "blockquote") {
                this.haveBlockquote = false;
                const length = this.result.length - open.offset;
                if (length) this.entities.push({ type: "blockquote", offset: open.offset, length, collapsed });
                this.nested.pop();
            }
        }
        if (this.nested.length) throw this.unclosed(this.nested[this.nested.length - 1]);
        return { text: this.result, entities: sortEntities(this.entities) };
    }
}

export function parseMarkdownV2(source: string, options: ParseOptions = {}): FormattedText {
    return new MarkdownV2Parser(source, options.strict ?? false).parse();
}
