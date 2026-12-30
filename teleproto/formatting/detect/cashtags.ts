import type { TextRange } from "../model";
import { codePointAt, codePointBefore, isHashtagLetter, isUsernameCharacter, skipForward } from "./characters";

const DOLLAR = 0x24;
const ONE_INCH = "1INCH";

function isUpperCaseLetter(code: number): boolean {
    return code >= 0x41 && code <= 0x5a;
}

function blocksCashtag(code: number): boolean {
    return code === DOLLAR || isHashtagLetter(code);
}

export function findCashtags(text: string): TextRange[] {
    const cashtags: TextRange[] = [];
    let position = 0;
    for (let dollar = text.indexOf("$"); dollar >= 0; dollar = text.indexOf("$", position)) {
        position = dollar + 1;
        if (dollar > 0 && blocksCashtag(codePointBefore(text, dollar))) continue;
        position = text.startsWith(ONE_INCH, position) ? position + ONE_INCH.length : skipForward(text, position, isUpperCaseLetter);
        const size = position - dollar - 1;
        if (size < 1 || size > 8) continue;
        if (text[position] === "@") {
            const usernameEnd = skipForward(text, position + 1, isUsernameCharacter);
            const usernameSize = usernameEnd - position - 1;
            if (usernameSize >= 3 && usernameSize <= 32) position = usernameEnd;
        }
        if (position < text.length && blocksCashtag(codePointAt(text, position))) continue;
        cashtags.push({ offset: dollar, length: position - dollar });
    }
    return cashtags;
}
