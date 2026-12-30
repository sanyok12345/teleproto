import type { TextRange } from "../model";
import { codePointAt, codePointBefore, isDigit, isWordCharacter, skipForward } from "./characters";

export interface MediaTimestamp {
    readonly range: TextRange;
    readonly timestamp: number;
}

const COLON = 0x3a;

function isTimestampCharacter(code: number): boolean {
    return isDigit(code) || code === COLON;
}

function matchMediaTimestamps(text: string): TextRange[] {
    const timestamps: TextRange[] = [];
    let position = 0;
    for (let colon = text.indexOf(":"); colon >= 0; colon = text.indexOf(":", position)) {
        let begin = colon;
        while (begin > 0 && isTimestampCharacter(text.charCodeAt(begin - 1))) begin--;
        position = skipForward(text, colon + 1, isTimestampCharacter);
        if (begin === colon || position === colon + 1 || !isDigit(text.charCodeAt(colon + 1))) continue;
        if (begin > 0 && isWordCharacter(codePointBefore(text, begin))) continue;
        if (isWordCharacter(codePointAt(text, position))) continue;
        timestamps.push({ offset: begin, length: position - begin });
    }
    return timestamps;
}

function parseTimestamp(value: string): number | undefined {
    const parts = value.split(":");
    const seconds = parts[parts.length - 1];
    if (parts.length > 3 || seconds.length !== 2 || Number(seconds) >= 60) return undefined;
    if (parts.length === 2) {
        const [minutes] = parts;
        if (!minutes || minutes.length > 4) return undefined;
        return Number(minutes) * 60 + Number(seconds);
    }
    const [hours, minutes] = parts;
    if (!hours || hours.length > 2 || !minutes || minutes.length > 2 || Number(minutes) >= 60) return undefined;
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

export function findMediaTimestamps(text: string): MediaTimestamp[] {
    const timestamps: MediaTimestamp[] = [];
    for (const range of matchMediaTimestamps(text)) {
        const timestamp = parseTimestamp(text.slice(range.offset, range.offset + range.length));
        if (timestamp !== undefined) timestamps.push({ range, timestamp });
    }
    return timestamps;
}
