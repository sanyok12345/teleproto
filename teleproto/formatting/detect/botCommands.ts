import type { TextRange } from "../model";
import { codePointAt, codePointBefore, codePoints, isUsernameCharacter, isWordCharacter, skipForward } from "./characters";

const COMMAND_NEIGHBOURS = codePoints("/<>");

function blocksCommand(code: number): boolean {
    return isWordCharacter(code) || COMMAND_NEIGHBOURS.has(code);
}

export function findBotCommands(text: string): TextRange[] {
    const commands: TextRange[] = [];
    let position = 0;
    for (let slash = text.indexOf("/"); slash >= 0; slash = text.indexOf("/", position)) {
        position = slash + 1;
        if (slash > 0 && blocksCommand(codePointBefore(text, slash))) continue;
        position = skipForward(text, position, isUsernameCharacter);
        const size = position - slash - 1;
        if (size < 1 || size > 64) continue;
        if (text[position] === "@") {
            const usernameStart = position + 1;
            position = skipForward(text, usernameStart, isUsernameCharacter);
            const usernameSize = position - usernameStart;
            if (usernameSize < 3 || usernameSize > 32) continue;
        }
        if (blocksCommand(codePointAt(text, position))) continue;
        commands.push({ offset: slash, length: position - slash });
    }
    return commands;
}
