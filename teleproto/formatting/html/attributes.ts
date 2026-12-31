import { toLowerAscii } from "../links/strings";
import { skip } from "../patterns";
import { decodeReferences } from "./references";

export interface TagAttributes {
    readonly attributes: Map<string, string>;
    readonly end: number;
    readonly selfClosing: boolean;
}

const SEPARATORS = /[\s/]*/y;
const NAME = /[^][^\s/>=<]*/y;
const SPACES = /\s*/y;
const UNQUOTED_VALUE = /[^\s><]*/y;

function readValue(source: string, begin: number): { raw: string; end: number } | undefined {
    const quote = source[begin];
    if (quote === '"' || quote === "'") {
        const end = source.indexOf(quote, begin + 1);
        return end < 0 ? undefined : { raw: source.slice(begin + 1, end), end: end + 1 };
    }
    const end = skip(UNQUOTED_VALUE, source, begin);
    return { raw: source.slice(begin, end), end };
}

export function readAttributes(source: string, start: number): TagAttributes | undefined {
    const attributes = new Map<string, string>();
    for (let pos = start; ; ) {
        const nameBegin = skip(SEPARATORS, source, pos);
        if (nameBegin >= source.length || source[nameBegin] === "<") return undefined;
        if (source[nameBegin] === ">") {
            return { attributes, end: nameBegin, selfClosing: nameBegin > pos && source[nameBegin - 1] === "/" };
        }
        const nameEnd = skip(NAME, source, nameBegin);
        const name = toLowerAscii(source.slice(nameBegin, nameEnd));
        pos = skip(SPACES, source, nameEnd);
        if (source[pos] !== "=") {
            attributes.set(name, "");
            continue;
        }
        const value = readValue(source, skip(SPACES, source, pos + 1));
        if (!value) return undefined;
        attributes.set(name, decodeReferences(value.raw, true));
        pos = value.end;
    }
}
