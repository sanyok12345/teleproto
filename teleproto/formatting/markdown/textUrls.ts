import type { FormattedText, TextEntity } from "../model";
import { SPLITTABLE_TYPES, entityEnd, isSplittable, splittableIndex, withRange } from "../rules";
import { checkedLink } from "../links/url";

interface TextUrlMatch {
    readonly textBegin: number;
    readonly textEnd: number;
    readonly urlBegin: number;
    readonly urlEnd: number;
}

function findTextUrls(text: string): TextUrlMatch[] {
    const result: TextUrlMatch[] = [];
    for (let i = 0; i < text.length; i++) {
        if (text[i] !== "[") continue;
        const textBegin = i;
        let textEnd = textBegin + 1;
        while (textEnd < text.length && text[textEnd] !== "]") textEnd++;
        i = textEnd;
        if (textEnd === text.length || textEnd === textBegin + 1) continue;
        const urlBegin = textEnd + 1;
        if (urlBegin === text.length || text[urlBegin] !== "(") continue;
        let urlEnd = urlBegin + 1;
        while (urlEnd < text.length && text[urlEnd] !== ")") urlEnd++;
        i = urlEnd;
        if (urlEnd < text.length && checkedLink(text.slice(urlBegin + 1, urlEnd))) {
            result.push({ textBegin, textEnd, urlBegin, urlEnd });
        }
    }
    return result;
}

export function parseTextUrls(source: string, entities: readonly TextEntity[]): FormattedText {
    let text = source;
    let resultText = "";
    let resultLength = 0;
    const resultEntities: TextEntity[] = [];
    let partEntities: TextEntity[] = [];
    const splittable: TextEntity[][] = SPLITTABLE_TYPES.map(() => []);
    let partBegin = 0;
    let maxEnd = 0;
    let skipped = 0;

    const addPart = (partEnd: number) => {
        if (maxEnd !== partBegin) {
            const kept = text.slice(0, maxEnd - partBegin);
            text = text.slice(kept.length);
            resultText += kept;
            resultEntities.push(...partEntities);
            partEntities = [];
            resultLength += maxEnd - partBegin;
        }
        const positions = SPLITTABLE_TYPES.map(() => 0);
        if (partEnd !== maxEnd) {
            const parsed = text.slice(0, partEnd - maxEnd);
            text = text.slice(parsed.length);
            let offset = maxEnd;
            let previous = 0;
            for (const match of findTextUrls(parsed)) {
                const before = parsed.slice(previous, match.textBegin);
                resultText += before;
                resultLength += before.length;
                offset += before.length;
                const label = parsed.slice(match.textBegin + 1, match.textEnd);
                const url = parsed.slice(match.urlBegin + 1, match.urlEnd);
                resultEntities.push({ type: "textUrl", offset: resultLength, length: label.length, url: checkedLink(url) });
                resultText += label;
                resultLength += label.length;
                const initial = 1 + label.length + 1 + 1 + url.length + 1;
                const labelEnd = offset + 1 + label.length;
                splittable.forEach((list, index) => {
                    while (positions[index] < list.length && list[positions[index]].offset < offset + initial) {
                        const entity = list[positions[index]];
                        let entityOffset = entity.offset;
                        let length = entityEnd(entity) > labelEnd ? labelEnd - entityOffset : entity.length;
                        if (entityOffset >= offset + 1) entityOffset--;
                        else if (entityOffset + length >= offset + 1) length--;
                        if (length > 0) {
                            if (entityOffset < offset && entityOffset + length > offset) {
                                resultEntities.push(withRange(entity, entityOffset - skipped, offset - entityOffset));
                                length -= offset - entityOffset;
                                entityOffset = offset;
                            }
                            resultEntities.push(withRange(entity, entityOffset - skipped, length));
                        }
                        if (entityEnd(entity) > offset + initial) {
                            list[positions[index]] = withRange(entity, offset + initial, entityEnd(entity) - offset - initial);
                        } else {
                            positions[index]++;
                        }
                    }
                });
                offset += initial;
                skipped += 4 + url.length;
                previous = match.urlEnd + 1;
            }
            resultText += parsed.slice(previous);
            resultLength += partEnd - offset;
        }
        splittable.forEach((list, index) => {
            while (positions[index] < list.length && list[positions[index]].offset < partEnd) {
                const entity = list[positions[index]];
                if (entityEnd(entity) > partEnd) {
                    resultEntities.push(withRange(entity, entity.offset - skipped, partEnd - entity.offset));
                    list[positions[index]] = withRange(entity, partEnd, entityEnd(entity) - partEnd);
                } else {
                    resultEntities.push(withRange(entity, entity.offset - skipped, entity.length));
                    positions[index]++;
                }
            }
            if (positions[index] === list.length) list.length = 0;
            else list.splice(0, list.length, list[list.length - 1]);
        });
        partBegin = partEnd;
    };

    for (const entity of entities) {
        if (isSplittable(entity)) {
            splittable[splittableIndex(entity.type)].push(entity);
            continue;
        }
        if (entity.offset > maxEnd) addPart(entity.offset);
        maxEnd = entityEnd(entity);
        partEntities.push(withRange(entity, entity.offset - skipped, entity.length));
    }
    addPart(partBegin + text.length);
    return { text: resultText, entities: resultEntities };
}
