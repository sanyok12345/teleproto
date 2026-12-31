import { checkedLink } from "../links/url";
import type { FormattedText, TextEntity } from "../model";
import { isSplittable } from "../rules";
import { cutOut } from "./cutOut";
import { partsBetween, sortBorders, splitAt, type Span } from "./parts";

interface TextUrl extends Span {
    readonly labelEnd: number;
    readonly url: string;
}

function findTextUrls(text: string, part: Span): TextUrl[] {
    const source = text.slice(part.begin, part.end);
    const found: TextUrl[] = [];
    let begin = source.indexOf("[");
    while (begin >= 0) {
        const labelEnd = source.indexOf("]", begin);
        if (labelEnd < 0) break;
        let end = labelEnd + 1;
        if (labelEnd > begin + 1 && source[end] === "(") {
            const urlEnd = source.indexOf(")", end);
            if (urlEnd < 0) break;
            const url = checkedLink(source.slice(end + 1, urlEnd));
            end = urlEnd + 1;
            if (url) found.push({ begin: part.begin + begin, labelEnd: part.begin + labelEnd, end: part.begin + end, url });
        }
        begin = source.indexOf("[", end);
    }
    return found;
}

export function parseTextUrls(text: string, entities: readonly TextEntity[]): FormattedText {
    if (!text.includes("[")) return { text, entities };
    const parts = partsBetween({ text, entities }, (entity) => !isSplittable(entity));
    const links = parts.flatMap((part) => findTextUrls(text, part));
    const labels = links.map(({ begin, labelEnd, url }): TextEntity => {
        return { type: "textUrl", offset: begin + 1, length: labelEnd - begin - 1, url };
    });
    const cuts = links.flatMap(({ begin, labelEnd, end }) => [{ begin, end: begin + 1 }, { begin: labelEnd, end }]);
    const borders = sortBorders([...cuts.flatMap(({ begin, end }) => [begin, end]), ...parts.map(({ end }) => end)]);
    const pieces = entities.flatMap((entity) => (isSplittable(entity) ? splitAt(entity, borders) : entity));
    return cutOut({ text, entities: [...labels, ...pieces] }, cuts);
}
