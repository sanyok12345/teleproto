import { toInt32, toLowerAscii } from "../links/strings";
import { matchFrom, skip } from "../patterns";
import { readAttributes } from "./attributes";
import { TAGS, applyAttribute, type Markup, type StartTag, type TagValues } from "./tags";

const COMMENT = /<!--(?:-?>|[^]*?(?:--!?>|$))/y;
const DECLARATION = /<[!?][^>]*>/y;
const START_TAG_NAME = /<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])/y;
const END_TAG_NAME = /[^\s>]*/y;
const SPACES = /\s*/y;

function lenientName(source: string): string {
    const name = toLowerAscii(source);
    return name === "spoiler" ? "tg-spoiler" : name;
}

function dateTag(attributes: ReadonlyMap<string, string>): StartTag {
    return {
        name: "tg-date",
        argument: "",
        date: toInt32(attributes.get("timestamp") ?? ""),
        format: {
            relative: attributes.has("relative"),
            shortTime: attributes.has("short-time"),
            longTime: attributes.has("long-time"),
            shortDate: attributes.has("short-date"),
            longDate: attributes.has("long-date"),
            dayOfWeek: attributes.has("day-of-week"),
        },
    };
}

function startTag(name: string, attributes: ReadonlyMap<string, string>): StartTag | undefined {
    if (name === "tg-date") return dateTag(attributes);
    if (name === "span") {
        const isSpoiler = attributes.get("class")?.split(/\s+/).includes("tg-spoiler");
        return isSpoiler ? { name, argument: "spoiler", date: 0 } : undefined;
    }
    if (!TAGS.has(name)) return undefined;
    const values: TagValues = { argument: "", date: 0 };
    for (const [attribute, value] of attributes) applyAttribute(name, attribute, value, values);
    return { name, ...values };
}

export class LenientTagReader {
    private readonly lastBracket: number;
    private endTag = { nameEnd: 0, end: 0 };

    constructor(private readonly source: string) {
        this.lastBracket = source.lastIndexOf(">");
    }

    read(begin: number): Markup {
        return this.readTag(begin) ?? { end: begin + 1, text: "<" };
    }

    private readTag(begin: number): Markup | undefined {
        switch (this.source[begin + 1]) {
            case "!":
            case "?":
                return this.readDeclaration(begin);
            case "/":
                return this.readEndTag(begin + 2);
            default:
                return this.readStartTag(begin);
        }
    }

    private readDeclaration(begin: number): Markup | undefined {
        const isComment = this.source.startsWith("<!--", begin);
        if (!isComment && begin > this.lastBracket) return undefined;
        return { end: skip(isComment ? COMMENT : DECLARATION, this.source, begin) };
    }

    private readEndTag(nameBegin: number): Markup | undefined {
        const { source } = this;
        if (nameBegin > this.endTag.nameEnd) {
            const nameEnd = skip(END_TAG_NAME, source, nameBegin);
            this.endTag = { nameEnd, end: skip(SPACES, source, nameEnd) };
        }
        const { nameEnd, end } = this.endTag;
        return source[end] === ">" ? { end: end + 1, closes: lenientName(source.slice(nameBegin, nameEnd)) } : undefined;
    }

    private readStartTag(begin: number): Markup | undefined {
        const written = matchFrom(START_TAG_NAME, this.source, begin)?.[1];
        if (!written) return undefined;
        const tag = readAttributes(this.source, begin + 1 + written.length);
        if (!tag) return undefined;
        const name = lenientName(written);
        const end = tag.end + 1;
        if (name === "br") return { end, text: "\n" };
        return { end, opens: tag.selfClosing ? undefined : startTag(name, tag.attributes) };
    }
}
