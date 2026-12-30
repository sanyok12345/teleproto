import type { TextRange } from "../model";
import { asciiLowerCase, codePointAt, codePointBefore, isUsernameCharacter, isWordCharacter, skipForward } from "./characters";

const SHORT_USERNAMES = new Set(["gif", "nft", "pic", "ufc", "vid"]);

function matchMentions(text: string): TextRange[] {
    const mentions: TextRange[] = [];
    let position = 0;
    for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", position)) {
        position = at + 1;
        if (at > 0 && isWordCharacter(codePointBefore(text, at))) continue;
        position = skipForward(text, position, isUsernameCharacter);
        const size = position - at - 1;
        if (size < 2 || size > 32 || isWordCharacter(codePointAt(text, position))) continue;
        mentions.push({ offset: at, length: position - at });
    }
    return mentions;
}

export function findMentions(text: string): TextRange[] {
    return matchMentions(text).filter(({ offset, length }) => {
        const username = text.slice(offset + 1, offset + length);
        return username.length >= 4 || SHORT_USERNAMES.has(asciiLowerCase(username));
    });
}
