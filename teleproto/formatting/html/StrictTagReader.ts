import { toLowerAscii } from "../links/strings";
import { skip } from "../patterns";
import { utf8Offset } from "../unicode";
import { decodeText } from "./references";
import { TAGS, applyAttribute, type Markup, type TagValues } from "./tags";

const TAG_NAME = /[^ \t\r\n\v\0>]*/y;
const ATTRIBUTE_NAME = /[^ \t\r\n\v\0=>/"']*/y;
const SPACES = /[ \t\r\n\v]*/y;
const TOKEN = /[0-9A-Za-z.-]*/y;
const QUOTED: Readonly<Record<string, RegExp>> = { '"': /[^"\0]*/y, "'": /[^'\0]*/y };

export class TagError extends Error {
    constructor(
        message: string,
        readonly scanned: number
    ) {
        super(message);
    }
}

export class StrictTagReader {
    private pos: number;

    constructor(
        private readonly source: string,
        private readonly begin: number,
        private readonly strict: boolean
    ) {
        this.pos = begin + 1;
    }

    read(openTag: string | undefined): Markup {
        return this.peek() === "/" ? this.readEndTag(openTag) : this.readStartTag();
    }

    private readEndTag(openTag: string | undefined): Markup {
        if (openTag === undefined) throw this.error("Unexpected end tag");
        this.pos++;
        const name = toLowerAscii(this.take(TAG_NAME));
        this.take(SPACES);
        if (this.peek() !== ">") throw this.error("Unclosed end tag");
        if (name && name !== openTag) {
            throw this.error("Unmatched end tag", this.begin, `, expected "</${openTag}>", found "</${name}>"`);
        }
        return { end: this.pos + 1, closes: name };
    }

    private readStartTag(): Markup {
        const name = toLowerAscii(this.take(TAG_NAME));
        if (this.isEnd()) throw this.error("Unclosed start tag");
        if (!TAGS.has(name)) throw this.error(`Unsupported start tag "${name}"`);
        const values: TagValues = { argument: "", date: 0 };
        for (this.take(SPACES); this.peek() !== ">"; this.take(SPACES)) this.readAttribute(name, values);
        if (name === "span" && values.argument !== "spoiler") throw this.error('Tag "span" must have class "tg-spoiler"');
        return { end: this.pos + 1, opens: { name, ...values } };
    }

    private readAttribute(tag: string, values: TagValues): void {
        const name = this.take(ATTRIBUTE_NAME);
        if (!name) throw this.error(`Empty attribute name in the tag "${tag}"`);
        this.take(SPACES);
        const hasValue = this.peek() === "=";
        if (hasValue) {
            this.pos++;
            this.take(SPACES);
        }
        if (this.isEnd()) throw this.error(`Unclosed start tag "${tag}"`);
        if (hasValue) {
            const value = this.readValue();
            if (this.isEnd()) throw this.error("Unclosed start tag");
            applyAttribute(tag, name, value, values);
        } else if (tag === "blockquote" && name === "expandable") {
            values.argument = "1";
        }
    }

    private readValue(): string {
        const quote = this.peek();
        if (!QUOTED[quote]) return this.readToken();
        this.pos++;
        const value = decodeText(this.take(QUOTED[quote]), this.strict, true);
        if (!this.isEnd()) this.pos++;
        return value;
    }

    private readToken(): string {
        const begin = this.pos;
        const token = this.take(TOKEN);
        if (!" \t\r\n\v\0>".includes(this.peek())) throw this.error("Unexpected end of name token", begin);
        return toLowerAscii(token);
    }

    private peek(): string {
        return this.source[this.pos] ?? "\0";
    }

    private isEnd(): boolean {
        return this.peek() === "\0";
    }

    private take(pattern: RegExp): string {
        const begin = this.pos;
        this.pos = skip(pattern, this.source, begin);
        return this.source.slice(begin, this.pos);
    }

    private error(problem: string, index = this.begin, details = ""): TagError {
        const offset = this.strict ? utf8Offset(this.source, index) : index;
        return new TagError(`${problem} at byte offset ${offset}${details}`, this.pos - this.begin);
    }
}
