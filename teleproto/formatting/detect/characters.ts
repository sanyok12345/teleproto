import { utf8Width } from "../unicode";
import { UNICODE_CATEGORIES } from "./unicodeCategories";
import { UNICODE_LOWERCASE } from "./unicodeLowercase";

const CATEGORIES = ["unknown", "letter", "decimalNumber", "number", "separator"] as const;

export type UnicodeCategory = (typeof CATEGORIES)[number];

interface RangeTable {
    readonly starts: readonly number[];
    readonly values: readonly number[];
}

let categoryTable: RangeTable | undefined;
let lowercaseTable: RangeTable | undefined;

function decodeRanges(data: string): RangeTable {
    const starts: number[] = [];
    const values: number[] = [];
    let start = 0;
    for (const token of data.split(",")) {
        const [gap, value = "0"] = token.split(":");
        start += parseInt(gap, 36);
        starts.push(start);
        values.push(parseInt(value, 36));
    }
    return { starts, values };
}

function rangeValue({ starts, values }: RangeTable, code: number): number {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
        const middle = (low + high + 1) >>> 1;
        if (starts[middle] <= code) low = middle;
        else high = middle - 1;
    }
    return values[low];
}

export function unicodeCategory(code: number): UnicodeCategory {
    categoryTable ??= decodeRanges(UNICODE_CATEGORIES);
    return CATEGORIES[rangeValue(categoryTable, code)];
}

function toLowerCodePoint(code: number): number {
    lowercaseTable ??= decodeRanges(UNICODE_LOWERCASE);
    return code + rangeValue(lowercaseTable, code);
}

export function unicodeLowerCase(text: string): string {
    return Array.from(text, (character) => String.fromCodePoint(toLowerCodePoint(character.codePointAt(0)!))).join("");
}

export function asciiLowerCase(text: string): string {
    return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

export function codePoints(characters: string): ReadonlySet<number> {
    return new Set(Array.from(characters, (character) => character.codePointAt(0)!));
}

export function isDigit(code: number): boolean {
    return code >= 0x30 && code <= 0x39;
}

export function isAsciiAlphanumeric(code: number): boolean {
    return isDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

export function isUsernameCharacter(code: number): boolean {
    return isAsciiAlphanumeric(code) || code === 0x5f;
}

export function isDomainLabelCharacter(code: number): boolean {
    return isUsernameCharacter(code) || code === 0x2d;
}

export function isWordCharacter(code: number): boolean {
    const category = unicodeCategory(code);
    return category === "letter" || category === "decimalNumber" || category === "number" || code === 0x5f;
}

export function isHashtagLetter(code: number): boolean {
    if (code === 0x5f || code === 0x200c || code === 0xb7 || (code >= 0xd80 && code <= 0xdff)) return true;
    const category = unicodeCategory(code);
    return category === "letter" || category === "decimalNumber";
}

export function isUrlUnicodeSymbol(code: number): boolean {
    if (code >= 0x2000 && code <= 0x206f) return code === 0x200c || code === 0x200d || (code >= 0x2010 && code <= 0x2015);
    return unicodeCategory(code) !== "separator";
}

export function codePointSize(code: number): number {
    return code > 0xffff ? 2 : 1;
}

export function codePointAt(text: string, index: number): number {
    return index + 1 < text.length ? text.codePointAt(index)! : text.charCodeAt(index) || 0;
}

export function codePointBefore(text: string, index: number): number {
    const pair = index >= 2 ? text.codePointAt(index - 2)! : 0;
    return pair > 0xffff ? pair : text.charCodeAt(index - 1);
}

export function skipForward(text: string, index: number, predicate: (code: number) => boolean): number {
    while (index < text.length) {
        const code = codePointAt(text, index);
        if (!predicate(code)) break;
        index += codePointSize(code);
    }
    return Math.min(index, text.length);
}

export function skipBackward(text: string, index: number, limit: number, predicate: (code: number) => boolean): number {
    while (index > limit) {
        const code = codePointBefore(text, index);
        if (!predicate(code)) break;
        index -= codePointSize(code);
    }
    return index;
}

export function utf8LengthExceeds(text: string, start: number, end: number, limit: number): boolean {
    let length = 0;
    for (let index = start; index < end; ) {
        const code = text.codePointAt(index)!;
        length += utf8Width(code);
        if (length > limit) return true;
        index += codePointSize(code);
    }
    return false;
}
