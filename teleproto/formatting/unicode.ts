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

export function utf8Length(text: string): number {
    let length = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(i + 1))) {
            length += 4;
            i++;
        } else {
            length += utf8Width(code);
        }
    }
    return length;
}

export function utf8Offset(text: string, end: number): number {
    return utf8Length(text.slice(0, end));
}
