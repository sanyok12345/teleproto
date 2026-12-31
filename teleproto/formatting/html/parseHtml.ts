import { FormattingError } from "../FormattingError";
import type { FormattedText, ParseOptions, TextEntity, TextRange } from "../model";
import { skip } from "../patterns";
import { sortEntities } from "../rules";
import { isWellFormed } from "../unicode";
import { LenientTagReader } from "./LenientTagReader";
import { OpenTags, type OpenTag } from "./OpenTags";
import { readReference } from "./references";
import { StrictTagReader, TagError } from "./StrictTagReader";
import { checkTag, tagEntity, type Markup } from "./tags";

export { readAttributes, type TagAttributes } from "./attributes";
export { decodeReferences } from "./references";

const RESCAN_LIMIT = 64;
const PLAIN_TEXT = /[^&<]*/y;
const START_TAG = /<[A-Za-z0-9-]+(?:[\s\0/>]|$)/y;

class HtmlParser {
    private result = "";
    private pos = 0;
    private hasSurrogates = false;
    private readonly entities: TextEntity[] = [];
    private readonly codeLanguages = new Map<TextEntity, string>();
    private readonly openTags = new OpenTags();
    private readonly lenientTags: LenientTagReader;
    private budget: number;

    constructor(
        private readonly source: string,
        private readonly strict: boolean
    ) {
        this.lenientTags = new LenientTagReader(source);
        this.budget = RESCAN_LIMIT * source.length;
    }

    parse(): FormattedText {
        while (this.pos < this.source.length) {
            const char = this.source[this.pos];
            if (char === "<") this.apply(this.readTag(this.pos));
            else if (char !== "&" || !this.addReference()) this.addText();
        }
        if (this.strict) this.checkEnd();
        while (this.openTags.innermost()) this.closeTag("");
        return { text: this.result, entities: sortEntities(this.entities) };
    }

    private checkEnd(): void {
        const tag = this.openTags.innermost();
        if (tag) throw new FormattingError(`Can't find end tag corresponding to start tag "${tag.name}"`);
        if (!this.hasSurrogates) return;
        throw new FormattingError(
            "Text contains invalid Unicode characters after decoding HTML entities, check for unmatched surrogate code units"
        );
    }

    private addText(): void {
        const end = skip(PLAIN_TEXT, this.source, this.pos + 1);
        this.result += this.source.slice(this.pos, end);
        this.pos = end;
    }

    private addReference(): boolean {
        const reference = readReference(this.source, this.pos, this.strict, false);
        if (!reference) return false;
        if (!isWellFormed(reference.value)) this.hasSurrogates = true;
        this.result += reference.value;
        this.pos = reference.end;
        return true;
    }

    private readTag(begin: number): Markup {
        if (!this.strict && !this.mayBeStrict(begin)) return this.lenientTags.read(begin);
        try {
            return new StrictTagReader(this.source, begin, this.strict).read(this.openTags.innermost()?.name);
        } catch (error) {
            if (!(error instanceof TagError)) throw error;
            if (this.strict) throw new FormattingError(error.message);
            this.budget -= error.scanned;
            return this.lenientTags.read(begin);
        }
    }

    private mayBeStrict(begin: number): boolean {
        return this.budget >= 0 && skip(START_TAG, this.source, begin) > begin;
    }

    private apply({ end, text, opens, closes }: Markup): void {
        this.pos = end;
        if (text) this.result += text;
        if (opens) this.openTags.add(opens, this.result.length);
        if (closes !== undefined) this.closeTag(closes);
    }

    private closeTag(name: string): void {
        const tag = this.openTags.close(name);
        if (tag) this.addEntity(tag);
    }

    private addEntity(tag: OpenTag): void {
        const range = { offset: tag.offset, length: this.result.length - tag.offset };
        if (!range.length) return;
        if (tag.name === "pre") return this.addPre(range);
        if (tag.name === "code") return this.addCode(range, tag.argument);
        if (this.strict) checkTag(tag);
        const entity = tagEntity(tag, range, this.result);
        if (entity) this.entities.push(entity);
    }

    private addPre({ offset, length }: TextRange): void {
        const code = this.lastOver(offset, length);
        const language = code && this.codeLanguages.get(code);
        if (language) this.entities.pop();
        this.entities.push({ type: "pre", offset, length, language: language ?? "" });
    }

    private addCode({ offset, length }: TextRange, language: string): void {
        const pre = this.lastOver(offset, length);
        if (language && pre?.type === "pre" && !pre.language) {
            this.entities[this.entities.length - 1] = { ...pre, language };
            return;
        }
        const code: TextEntity = { type: "code", offset, length };
        this.entities.push(code);
        if (language) this.codeLanguages.set(code, language);
    }

    private lastOver(offset: number, length: number): TextEntity | undefined {
        const last = this.entities.at(-1);
        return last?.offset === offset && last.length === length ? last : undefined;
    }
}

export function parseHtml(html: string, options: ParseOptions = {}): FormattedText {
    return new HtmlParser(html, options.strict ?? false).parse();
}
