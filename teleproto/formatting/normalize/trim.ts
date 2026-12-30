import { MAX_UNIT_BYTES, isHighSurrogate, isLowSurrogate } from "../unicode";

const TRIMMED = new Set([0x20, 0x09, 0x0d, 0x0a, 0x00, 0x0b]);
const INVISIBLE = new Set([0x20, 0x0a, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202e, 0xfeff, 0xa0]);

function isSpaceLike(code: number): boolean {
    return (
        code === 0x1680 ||
        code === 0x180e ||
        (code >= 0x2000 && code <= 0x200a) ||
        code === 0x202f ||
        code === 0x205f ||
        code === 0x2800 ||
        code === 0x3000 ||
        code === 0xfffc ||
        (code >= 0xe0000 && code <= 0xe007f)
    );
}

export function lastVisibleIndex(text: string): number {
    for (let i = text.length - 1; i >= 0; i--) {
        const code = text.charCodeAt(i);
        if (code !== 0x20 && code !== 0x0a) return i;
    }
    return -1;
}

export function leadingWhitespace(text: string, limit: number): number {
    let count = 0;
    while (count < limit && (text[count] === " " || text[count] === "\n")) count++;
    return count;
}

function isVisible(char: string): boolean {
    const code = char.codePointAt(0)!;
    return !isSpaceLike(code) && !TRIMMED.has(code) && !INVISIBLE.has(code);
}

export function isEmptyString(text: string): boolean {
    for (const char of text) if (isVisible(char)) return false;
    const codes = Array.from(text, (char) => {
        const code = char.codePointAt(0)!;
        return isSpaceLike(code) ? 0x20 : code;
    });
    let begin = 0;
    let end = codes.length;
    while (begin < end && TRIMMED.has(codes[begin])) begin++;
    while (begin < end && TRIMMED.has(codes[end - 1])) end--;
    for (let i = begin; i < end; i++) {
        if (!INVISIBLE.has(codes[i])) return false;
    }
    return true;
}

export function truncateUtf8(text: string, maxBytes: number): string {
    if (text.length * MAX_UNIT_BYTES <= maxBytes) return text;
    let bytes = 0;
    let i = 0;
    while (i < text.length) {
        const code = text.charCodeAt(i);
        const pair = isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(i + 1));
        const width = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
        if (bytes + width > maxBytes) break;
        bytes += width;
        i += pair ? 2 : 1;
    }
    return text.slice(0, i);
}
