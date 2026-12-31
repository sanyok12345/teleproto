import { FormattingError } from "../FormattingError";
import { emojiOrDateEntity, linkEntity } from "../links/entities";
import type { FormattedText, ParseOptions } from "../model";
import { utf8Offset } from "../unicode";
import { DraftText, type OpenMarker } from "./DraftText";
import { LiteralMarkers } from "./LiteralMarkers";
import { MARKERS, closesAt, opensAt, plainTextEnd, readCodeHeader } from "./markers";
import { readUrl } from "./readUrl";

class MarkdownError extends Error {
    constructor(
        message: string,
        readonly marker: OpenMarker
    ) {
        super(message);
    }
}

class MarkdownV2Parser {
    private pos = 0;
    private readonly draft = new DraftText();
    private readonly literals: LiteralMarkers;

    constructor(
        private readonly source: string,
        private readonly strict: boolean
    ) {
        this.literals = new LiteralMarkers(source.length);
    }

    parse(): FormattedText {
        for (;;) {
            try {
                while (this.pos < this.source.length) this.readNext();
                this.checkEnd();
                return this.draft.finish();
            } catch (error) {
                if (!(error instanceof MarkdownError)) throw error;
                if (this.strict) throw new FormattingError(error.message);
                this.goBack(error.marker);
            }
        }
    }

    private readNext(): void {
        const { pos, source, draft } = this;
        if (source[pos] === "\\") return this.readEscaped();
        const marker = draft.innermost();
        const plainEnd = plainTextEnd(source, pos, marker?.kind);
        if (plainEnd > pos) this.addText(source.slice(pos, plainEnd));
        else if (this.literals.has(pos)) this.addText(source[pos]);
        else if (draft.inQuote && source[pos] === "\n" && source[pos + 1] !== ">") this.closeQuoteLine();
        else if (marker && closesAt(source, pos, marker.kind)) this.closeMarker(marker);
        else this.openMarker();
    }

    private addText(text: string): void {
        this.draft.add(text);
        this.pos += text.length;
    }

    private readEscaped(): void {
        const code = this.source.charCodeAt(this.pos + 1);
        if (!(code > 0 && code <= 126)) return this.addText("\\");
        this.draft.addEscaped(this.source[this.pos + 1]);
        this.pos += 2;
    }

    private openMarker(): void {
        const { pos, source, draft } = this;
        const kind = opensAt(source, pos);
        if (kind === "pre") {
            const { language, end } = readCodeHeader(source, pos + MARKERS.pre.open.length);
            draft.open(language ? "preCode" : "pre", pos, language);
            this.pos = end;
        } else if (kind) {
            draft.open(kind, pos);
            this.pos += MARKERS[kind].open.length;
        } else if (source[pos] === "\n") {
            draft.addLineBreak();
            this.pos++;
        } else if (source[pos] === ">" && draft.openQuote(pos)) {
            this.pos++;
        } else {
            this.addReserved(source[pos]);
        }
    }

    private addReserved(char: string): void {
        if (this.strict) throw new FormattingError(`Character '${char}' is reserved and must be escaped with the preceding '\\'`);
        this.literals.add(this.pos);
        this.addText(char);
    }

    private closeMarker(marker: OpenMarker): void {
        const { close, style } = MARKERS[marker.kind];
        const end = this.pos + close.length;
        if (marker.kind === "textUrl") return this.closeLink(marker, end);
        if (marker.kind === "customEmoji") return this.closeEmoji(marker, end);
        const { offset, length } = this.draft.rangeOf(marker);
        this.draft.close(style ? { type: style, offset, length } : { type: "pre", offset, length, language: marker.language });
        this.pos = end;
    }

    private closeLink(marker: OpenMarker, labelEnd: number): void {
        const link = this.source[labelEnd] === "(" ? this.readUrl(labelEnd + 1, marker) : undefined;
        const url = link?.url ?? this.draft.text.slice(marker.offset);
        this.draft.close(linkEntity(this.draft.rangeOf(marker), url));
        this.pos = link?.end ?? labelEnd;
    }

    private closeEmoji(marker: OpenMarker, labelEnd: number): void {
        if (this.source[labelEnd] !== "(") throw new MarkdownError("The entity must contain a tg://emoji or tg://time URL", marker);
        const { url, end } = this.readUrl(labelEnd + 1, marker);
        const entity = emojiOrDateEntity(this.draft.rangeOf(marker), url);
        if (!entity) throw new MarkdownError("Invalid tg://emoji or tg://time URL specified", marker);
        this.draft.close(entity);
        this.pos = end;
    }

    private readUrl(begin: number, marker: OpenMarker): { url: string; end: number } {
        const link = readUrl(this.source, begin);
        if (link) return link;
        if (this.source.includes(")", begin)) this.pos = this.source.length;
        throw this.unclosed(marker, "a URL", begin);
    }

    private closeQuoteLine(): void {
        const { draft, pos } = this;
        const collapsed = draft.hasCollapsedMark(pos) || (draft.hasCollapsedMark(pos - 1) && draft.text.endsWith("\r"));
        draft.addLineBreak();
        this.closeQuote(collapsed);
        this.pos++;
    }

    private closeQuote(collapsed: boolean): void {
        if (collapsed) this.draft.close();
        const quote = this.draft.innermost()!;
        if (quote.kind !== "blockquote") throw this.unclosed(quote);
        this.draft.closeQuote(quote, collapsed);
    }

    private checkEnd(): void {
        const { draft } = this;
        if (draft.inQuote) this.closeQuote(draft.hasCollapsedMark(this.source.length));
        const marker = draft.innermost();
        if (marker) throw this.unclosed(marker);
    }

    private goBack(failed: OpenMarker): void {
        const marker = this.literals.giveUp(failed, this.draft.outermost(), this.pos);
        this.draft.goBack(marker);
        this.pos = marker.begin;
    }

    private unclosed(marker: OpenMarker, what = `${MARKERS[marker.kind].name} entity`, begin = marker.begin): MarkdownError {
        const offset = this.strict ? utf8Offset(this.source, begin) : begin;
        return new MarkdownError(`Can't find end of ${what} at byte offset ${offset}`, marker);
    }
}

export function parseMarkdownV2(source: string, options: ParseOptions = {}): FormattedText {
    return new MarkdownV2Parser(source, options.strict ?? false).parse();
}
