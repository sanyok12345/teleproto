export const MAX_UNIT_BYTES = 3;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function isHighSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdbff;
}

export function isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
}

export function isWellFormed(text: string): boolean {
    return !LONE_SURROGATE.test(text);
}

export function toWellFormed(text: string): string {
    return isWellFormed(text) ? text : text.replace(new RegExp(LONE_SURROGATE, "g"), "\ufffd");
}

export function utf8Width(code: number): number {
    if (code < 0x80) return 1;
    if (code < 0x800) return 2;
    return code > 0xffff ? 4 : 3;
}

export function codePointLength(text: string, index: number): number {
    return isHighSurrogate(text.charCodeAt(index)) && isLowSurrogate(text.charCodeAt(index + 1)) ? 2 : 1;
}

export function utf8Length(text: string): number {
    let length = 0;
    for (let i = 0; i < text.length; ) {
        const size = codePointLength(text, i);
        length += size === 2 ? 4 : utf8Width(text.charCodeAt(i));
        i += size;
    }
    return length;
}

export function utf8Offset(text: string, end: number): number {
    return utf8Length(text.slice(0, end));
}
