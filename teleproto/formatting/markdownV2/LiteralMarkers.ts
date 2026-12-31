import type { OpenMarker } from "./DraftText";
import { MARKERS } from "./markers";

const REPARSE_LIMIT = 64;

export class LiteralMarkers {
    private readonly positions = new Set<number>();
    private allFrom = Infinity;
    private budget: number;

    constructor(sourceLength: number) {
        this.budget = REPARSE_LIMIT * sourceLength;
    }

    has(pos: number): boolean {
        return pos >= this.allFrom || this.positions.has(pos);
    }

    add(pos: number, length = 1): void {
        for (let i = 0; i < length; i++) this.positions.add(pos + i);
    }

    giveUp(unclosed: OpenMarker, outermost: OpenMarker, readUntil: number): OpenMarker {
        this.budget -= readUntil - unclosed.begin;
        const marker = this.budget < 0 ? outermost : unclosed;
        if (this.budget < 0) this.allFrom = marker.begin;
        this.add(marker.begin, MARKERS[marker.kind].open.length);
        return marker;
    }
}
