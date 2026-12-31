import type { FormattedText, TextEntity } from "../model";
import { isPre } from "../rules";
import { cutOut } from "./cutOut";
import { findMarkers, hasMarkers } from "./markers";
import { pairAcrossCode, pairInParts } from "./pairs";
import { partsBetween } from "./parts";

const STYLES = { _: "italic", "*": "bold", "~": "strike", "|": "spoiler" } as const;

export function parseStyles(source: FormattedText, acrossCode: boolean): FormattedText {
    const { text, entities } = source;
    if (!hasMarkers(text)) return source;
    const markers = findMarkers(source, partsBetween(source, isPre));
    const pairs = acrossCode ? pairAcrossCode(text, markers) : pairInParts(markers);
    const styles = pairs.map(([open, close]): TextEntity => {
        const offset = open.at + 2;
        return { type: STYLES[open.char], offset, length: close.at - offset };
    });
    const cuts = pairs.flat().map(({ at }) => ({ begin: at, end: at + 2 }));
    return cutOut({ text, entities: [...entities, ...styles] }, cuts.sort((a, b) => a.begin - b.begin));
}
