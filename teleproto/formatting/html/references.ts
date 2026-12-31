import { matchFrom } from "../patterns";
import { NAMED_REFERENCES } from "./namedReferences";

export interface Reference {
    readonly value: string;
    readonly end: number;
}

const BASIC_REFERENCES = new Map([
    ["lt", 0x3c],
    ["gt", 0x3e],
    ["amp", 0x26],
    ["quot", 0x22],
]);
const BASIC_REFERENCE = /&(?:#[xX]([0-9a-fA-F]{1,6})(?![0-9a-fA-F])|#([0-9]{1,7})(?![0-9])|([A-Za-z]+));?/y;
const NAMED_REFERENCE = /&([A-Za-z][A-Za-z0-9]*;?)/y;
const MAX_CODE_POINT = 0x10ffff;

function readBasicReference(text: string, pos: number, strict: boolean): Reference | undefined {
    const match = matchFrom(BASIC_REFERENCE, text, pos);
    if (!match) return undefined;
    const [{ length }, hex, decimal, name] = match;
    const code = name ? BASIC_REFERENCES.get(name) : parseInt(hex ?? decimal, hex ? 16 : 10);
    if (!code || code >= MAX_CODE_POINT) return undefined;
    const isSurrogate = code >= 0xd800 && code <= 0xdfff;
    return { value: isSurrogate && !strict ? "\ufffd" : String.fromCodePoint(code), end: pos + length };
}

function readNamedReference(text: string, pos: number, inAttribute: boolean): Reference | undefined {
    const name = matchFrom(NAMED_REFERENCE, text, pos)?.[1];
    if (!name || (inAttribute && !name.endsWith(";"))) return undefined;
    const value = NAMED_REFERENCES.get(name);
    return value === undefined ? undefined : { value, end: pos + 1 + name.length };
}

export function readReference(text: string, pos: number, strict: boolean, inAttribute: boolean): Reference | undefined {
    const reference = readBasicReference(text, pos, strict);
    return reference || strict ? reference : readNamedReference(text, pos, inAttribute);
}

export function decodeText(raw: string, strict: boolean, inAttribute: boolean): string {
    let decoded = "";
    let done = 0;
    let pos = raw.indexOf("&");
    while (pos >= 0) {
        const reference = readReference(raw, pos, strict, inAttribute);
        if (reference) {
            decoded += raw.slice(done, pos) + reference.value;
            done = reference.end;
        }
        pos = raw.indexOf("&", reference?.end ?? pos + 1);
    }
    return decoded + raw.slice(done);
}

export function decodeReferences(raw: string, inAttribute = false): string {
    return decodeText(raw, false, inAttribute);
}
