import type { PlainEntityType } from "../model";
import { matchFrom, skip } from "../patterns";

export type MarkerKind =
    | "bold"
    | "italic"
    | "underline"
    | "strike"
    | "spoiler"
    | "code"
    | "pre"
    | "preCode"
    | "textUrl"
    | "customEmoji"
    | "blockquote";

interface Marker {
    readonly name: string;
    readonly open: string;
    readonly close: string;
    readonly style?: PlainEntityType;
}

export const MARKERS: Readonly<Record<MarkerKind, Marker>> = {
    bold: { name: "Bold", open: "*", close: "*", style: "bold" },
    italic: { name: "Italic", open: "_", close: "_", style: "italic" },
    underline: { name: "Underline", open: "__", close: "__", style: "underline" },
    strike: { name: "Strikethrough", open: "~", close: "~", style: "strike" },
    spoiler: { name: "Spoiler", open: "||", close: "||", style: "spoiler" },
    code: { name: "Code", open: "`", close: "`", style: "code" },
    pre: { name: "Pre", open: "```", close: "```" },
    preCode: { name: "PreCode", open: "```", close: "```" },
    textUrl: { name: "TextUrl", open: "[", close: "]" },
    customEmoji: { name: "CustomEmoji", open: "![", close: "]" },
    blockquote: { name: "BlockQuote", open: ">", close: "\n" },
};

const PLAIN_TEXT = /[^\\_*[\]()~`>#+\-=|{}.!\n]+/y;
const PLAIN_CODE = /[^\\`]+/y;
const CODE_HEADER = /([^ \t\r\n\0\v`]+(?=[ \t\r\n\0\v]))?(?:\r\n|\n\r|\n|\r)?/y;

export function plainTextEnd(source: string, at: number, inside: MarkerKind | undefined): number {
    const isCode = inside === "code" || inside === "pre" || inside === "preCode";
    return skip(isCode ? PLAIN_CODE : PLAIN_TEXT, source, at);
}

export function opensAt(source: string, at: number): MarkerKind | undefined {
    const next = source[at + 1];
    switch (source[at]) {
        case "*":
            return "bold";
        case "_":
            return next === "_" ? "underline" : "italic";
        case "~":
            return "strike";
        case "|":
            return next === "|" ? "spoiler" : undefined;
        case "`":
            return next === "`" && source[at + 2] === "`" ? "pre" : "code";
        case "[":
            return "textUrl";
        case "!":
            return next === "[" ? "customEmoji" : undefined;
        default:
            return undefined;
    }
}

export function closesAt(source: string, at: number, kind: MarkerKind): boolean {
    if (kind === "blockquote" || (kind === "italic" && source[at + 1] === "_")) return false;
    return source.startsWith(MARKERS[kind].close, at);
}

export function readCodeHeader(source: string, begin: number): { language: string; end: number } {
    const [header, language = ""] = matchFrom(CODE_HEADER, source, begin)!;
    return { language, end: begin + header.length };
}
