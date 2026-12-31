import type { FormattedText, TextEntity, TextRange } from "../model";
import { sortEntities } from "../rules";
import { MARKERS, type MarkerKind } from "./markers";

export interface OpenMarker {
    readonly kind: MarkerKind;
    readonly language: string;
    readonly begin: number;
    readonly offset: number;
    readonly depth: number;
    readonly entityCount: number;
    readonly inQuote: boolean;
    readonly canStartQuote: boolean;
}

export class DraftText {
    text = "";
    inQuote = false;
    private canStartQuote = true;
    private readonly entities: TextEntity[] = [];
    private readonly markers: OpenMarker[] = [];

    add(text: string): void {
        this.text += text;
        this.canStartQuote &&= /^\r*$/.test(text);
    }

    addEscaped(char: string): void {
        this.text += char;
        if (char !== "\r") this.canStartQuote = char === "\n";
    }

    addLineBreak(): void {
        this.text += "\n";
        this.canStartQuote = true;
    }

    innermost(): OpenMarker | undefined {
        return this.markers.at(-1);
    }

    outermost(): OpenMarker {
        return this.markers[0];
    }

    rangeOf({ offset }: OpenMarker): TextRange {
        return { offset, length: this.text.length - offset };
    }

    open(kind: MarkerKind, begin: number, language = ""): void {
        this.markers.push({
            kind,
            language,
            begin,
            offset: this.text.length,
            depth: this.markers.length,
            entityCount: this.entities.length,
            inQuote: this.inQuote,
            canStartQuote: this.canStartQuote,
        });
    }

    openQuote(begin: number): boolean {
        if (!this.canStartQuote) return false;
        if (!this.inQuote) this.open("blockquote", begin);
        this.inQuote = true;
        return true;
    }

    close(entity?: TextEntity): void {
        if (entity?.length) this.entities.push(entity);
        this.markers.pop();
    }

    closeQuote(quote: OpenMarker, collapsed: boolean): void {
        const { offset, length } = this.rangeOf(quote);
        this.close({ type: "blockquote", offset, length, collapsed });
        this.inQuote = false;
    }

    hasCollapsedMark(end: number): boolean {
        const marker = this.innermost();
        return marker?.kind === "spoiler" && marker.begin + MARKERS.spoiler.open.length === end;
    }

    goBack(marker: OpenMarker): void {
        this.markers.length = marker.depth;
        this.entities.length = marker.entityCount;
        this.text = this.text.slice(0, marker.offset);
        this.inQuote = marker.inQuote;
        this.canStartQuote = marker.canStartQuote;
    }

    finish(): FormattedText {
        return { text: this.text, entities: sortEntities(this.entities) };
    }
}
