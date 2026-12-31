import type { FormattedText, TextEntity } from "../model";
import { cutOut } from "./cutOut";
import { partsBetween, type Span } from "./parts";

const CODE = /(?<!`)(```|`)(?!`)([^]+?)(?<!`)\1(?!`)/g;
const LANGUAGE_LINE = /^([\x21-\x7e]*)\n(?=[^])/;

export function parseCode(source: FormattedText): FormattedText {
    const { text, entities } = source;
    if (!text.includes("`")) return source;
    const found: TextEntity[] = [];
    const cuts: Span[] = [];
    for (const part of partsBetween(source, () => true)) {
        for (const { 0: marked, 1: ticks, 2: content, index } of text.slice(part.begin, part.end).matchAll(CODE)) {
            const isPre = ticks === "```";
            const [languageLine, language] = (isPre && LANGUAGE_LINE.exec(content)) || ["", ""];
            const begin = part.begin + index;
            const offset = begin + ticks.length + languageLine.length;
            const length = content.length - languageLine.length;
            found.push(isPre ? { type: "pre", offset, length, language } : { type: "code", offset, length });
            cuts.push({ begin, end: offset }, { begin: offset + length, end: begin + marked.length });
        }
    }
    return cutOut({ text, entities: [...entities, ...found] }, cuts);
}
