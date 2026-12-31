import type { FormattedText, ParseOptions } from "../model";
import { removeEmptyEntities } from "../normalize/nesting";
import { entityEnd, isBlockquote, sortEntities, withRange } from "../rules";
import { parseCode } from "./code";
import { parseAroundQuotes } from "./quotes";
import { parseStyles } from "./styles";
import { parseTextUrls } from "./textUrls";

const MARKUP = /[`[]|([_*~|])\1/;

function trimEntities({ text, entities }: FormattedText): FormattedText {
    const inside = entities.map((entity) => {
        const offset = Math.max(0, entity.offset);
        return withRange(entity, offset, Math.min(text.length, entityEnd(entity)) - offset);
    });
    return { text, entities: sortEntities(removeEmptyEntities(inside)) };
}

function parsePart(part: FormattedText, strict: boolean): FormattedText {
    const { text, entities } = parseCode(part);
    const acrossCode = !strict && !part.entities.length;
    return parseStyles(parseTextUrls(text, entities), acrossCode);
}

export function parseMarkdown(input: FormattedText, options: ParseOptions = {}): FormattedText {
    const strict = options.strict ?? false;
    if (!MARKUP.test(input.text)) return { text: input.text, entities: sortEntities([...input.entities]) };
    const source = trimEntities(input);
    if (!source.entities.some(isBlockquote)) return parsePart(source, strict);
    return parseAroundQuotes(source, (part) => parsePart(part, strict));
}
