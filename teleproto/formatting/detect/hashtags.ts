import type { TextRange } from "../model";
import { codePointAt, codePointBefore, codePointSize, isHashtagLetter, isUsernameCharacter, skipForward, unicodeCategory } from "./characters";

const MAX_HASHTAG_LENGTH = 256;
const MAX_USERNAME_LENGTH = 32;
const MIN_USERNAME_LENGTH = 3;

export function findHashtags(text: string): TextRange[] {
    const hashtags: TextRange[] = [];
    let position = 0;
    for (let hash = text.indexOf("#"); hash >= 0; hash = text.indexOf("#", position)) {
        position = hash + 1;
        if (hash > 0 && isHashtagLetter(codePointBefore(text, hash))) continue;
        let size = 0;
        let end = -1;
        let hasLetter = false;
        while (position < text.length) {
            const code = codePointAt(text, position);
            if (!isHashtagLetter(code)) break;
            position += codePointSize(code);
            if (size === MAX_HASHTAG_LENGTH - 1) end = position;
            if (size < MAX_HASHTAG_LENGTH) {
                hasLetter ||= unicodeCategory(code) === "letter";
                size++;
            }
        }
        if (size === 0) continue;
        if (end < 0) end = position;
        if (end === position && text[position] === "@") {
            const usernameStart = position + 1;
            const usernameEnd = Math.min(skipForward(text, usernameStart, isUsernameCharacter), usernameStart + MAX_USERNAME_LENGTH);
            if (usernameEnd - usernameStart >= MIN_USERNAME_LENGTH) {
                position = usernameEnd;
                end = usernameEnd;
            }
        }
        if (text[position] === "#" || !hasLetter) continue;
        hashtags.push({ offset: hash, length: end - hash });
    }
    return hashtags;
}
