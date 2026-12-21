import type { DateFormat, PlainEntityType, TextEntity } from "../../teleproto/formatting/model";
import fixtures from "./fixtures/entities.json";

export { fixtures };

export type EntityTuple = [string, number, number, ...(string | number)[]];

export const ENTITY_TYPES = [
    "Mention",
    "Hashtag",
    "BotCommand",
    "Url",
    "EmailAddress",
    "Bold",
    "Italic",
    "Code",
    "Pre",
    "PreCode",
    "TextUrl",
    "MentionName",
    "Cashtag",
    "PhoneNumber",
    "Underline",
    "Strikethrough",
    "BlockQuote",
    "BankCardNumber",
    "MediaTimestamp",
    "Spoiler",
    "CustomEmoji",
    "ExpandableBlockQuote",
    "FormattedDate",
    "TonAddress",
] as const;

const PLAIN: Record<string, PlainEntityType> = {
    Mention: "mention",
    Hashtag: "hashtag",
    BotCommand: "botCommand",
    Url: "url",
    EmailAddress: "email",
    Bold: "bold",
    Italic: "italic",
    Code: "code",
    Cashtag: "cashtag",
    PhoneNumber: "phone",
    Underline: "underline",
    Strikethrough: "strike",
    BankCardNumber: "bankCard",
    Spoiler: "spoiler",
    TonAddress: "tonAddress",
};

const NAMES = Object.fromEntries(Object.entries(PLAIN).map(([name, type]) => [type, name]));

const DATE_FLAGS = ["relative", "shortTime", "longTime", "shortDate", "longDate", "dayOfWeek"] as const;

export function dateFormat(flags: number): DateFormat {
    const [relative, shortTime, longTime, shortDate, longDate, dayOfWeek] = DATE_FLAGS.map((_, bit) => (flags & (1 << bit)) !== 0);
    return { relative, shortTime, longTime, shortDate, longDate, dayOfWeek };
}

export function dateFlags(format: DateFormat): number {
    return DATE_FLAGS.reduce((flags, flag, bit) => (format[flag] ? flags | (1 << bit) : flags), 0);
}

export function toEntity([type, offset, length, argument, extra]: EntityTuple): TextEntity {
    switch (type) {
        case "Pre":
            return { type: "pre", offset, length, language: "" };
        case "PreCode":
            return { type: "pre", offset, length, language: String(argument ?? "") };
        case "TextUrl":
            return { type: "textUrl", offset, length, url: String(argument ?? "") };
        case "MentionName":
            return { type: "mentionName", offset, length, userId: BigInt(argument ?? 0) };
        case "CustomEmoji":
            return { type: "customEmoji", offset, length, documentId: BigInt(argument ?? 0) };
        case "BlockQuote":
        case "ExpandableBlockQuote":
            return { type: "blockquote", offset, length, collapsed: type === "ExpandableBlockQuote" };
        case "FormattedDate":
            return { type: "formattedDate", offset, length, date: Number(argument ?? 0), format: dateFormat(Number(extra ?? 0)) };
        case "MediaTimestamp":
            return { type: "mediaTimestamp", offset, length, timestamp: Number(argument ?? -1) };
    }
    const plain = PLAIN[type];
    if (!plain) throw new Error(`Unknown entity type ${type}`);
    return { type: plain, offset, length };
}

export function fromEntity(entity: TextEntity): EntityTuple {
    const { offset, length } = entity;
    switch (entity.type) {
        case "pre":
            return entity.language ? ["PreCode", offset, length, entity.language] : ["Pre", offset, length];
        case "textUrl":
            return ["TextUrl", offset, length, entity.url];
        case "mentionName":
            return ["MentionName", offset, length, entity.userId.toString()];
        case "customEmoji":
            return ["CustomEmoji", offset, length, entity.documentId.toString()];
        case "blockquote":
            return [entity.collapsed ? "ExpandableBlockQuote" : "BlockQuote", offset, length];
        case "formattedDate":
            return ["FormattedDate", offset, length, entity.date, dateFlags(entity.format)];
        case "mediaTimestamp":
            return ["MediaTimestamp", offset, length, entity.timestamp];
    }
    return [NAMES[entity.type], offset, length];
}

export function seededRandom(seed: number): (min: number, max: number) => number {
    let state = seed >>> 0;
    return (min, max) => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        return min + Math.floor(value * (max - min + 1));
    };
}
