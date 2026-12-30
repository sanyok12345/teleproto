import type { TextRange } from "../model";
import { codePointAt, codePointBefore, codePoints, isDigit, skipForward, unicodeCategory } from "./characters";

const SPACE = 0x20;
const HYPHEN = 0x2d;
const BLOCKING_PREVIOUS = codePoints(".,+-_");
const BLOCKING_NEXT = codePoints("-_");

function isCardCharacter(code: number): boolean {
    return isDigit(code) || code === SPACE || code === HYPHEN;
}

function matchBankCardNumbers(text: string): TextRange[] {
    const cards: TextRange[] = [];
    let position = 0;
    for (;;) {
        position = skipForward(text, position, (code) => !isDigit(code));
        if (position === text.length) return cards;
        if (position > 0) {
            const previous = codePointBefore(text, position);
            if (BLOCKING_PREVIOUS.has(previous) || unicodeCategory(previous) === "letter") {
                position = skipForward(text, position, isCardCharacter);
                continue;
            }
        }
        const begin = position;
        let digits = 0;
        for (; position < text.length && isCardCharacter(text.charCodeAt(position)); position++) {
            const code = text.charCodeAt(position);
            if (code === SPACE && digits >= 16 && digits <= 19 && digits === position - begin) break;
            if (isDigit(code)) digits++;
        }
        if (digits < 13 || digits > 19) continue;
        let end = position;
        while (!isDigit(text.charCodeAt(end - 1))) end--;
        if (end - begin > 2 * digits - 1) continue;
        if (end < text.length) {
            const next = codePointAt(text, end);
            if (BLOCKING_NEXT.has(next) || unicodeCategory(next) === "letter") continue;
        }
        cards.push({ offset: begin, length: end - begin });
    }
}

function isValidBankCard(card: string): boolean {
    const digits = card.replace(/[^0-9]/g, "");
    const count = digits.length;
    let sum = 0;
    for (let index = 0; index < count; index++) {
        const digit = Number(digits[count - 1 - index]);
        sum += index % 2 === 0 ? digit : digit < 5 ? 2 * digit : 2 * digit - 9;
    }
    if (sum % 10 !== 0) return false;
    const prefix2 = Number(digits.slice(0, 2));
    const prefix4 = Number(digits.slice(0, 4));
    if (digits[0] === "4") return count === 13 || count === 16 || count === 18 || count === 19;
    if ((prefix2 >= 51 && prefix2 <= 55) || (prefix4 >= 2221 && prefix4 <= 2720)) return count === 16;
    if (prefix2 === 34 || prefix2 === 37) return count === 15;
    if (prefix2 === 62 || prefix2 === 81) return count >= 16;
    if (prefix4 >= 2200 && prefix4 <= 2204) return count === 16;
    return true;
}

export function findBankCardNumbers(text: string): TextRange[] {
    return matchBankCardNumbers(text).filter(({ offset, length }) => isValidBankCard(text.slice(offset, offset + length)));
}
