import bigInt = require("big-integer");
import { Api } from "../tl";
import { toNativeBigInt } from "../platform/bigInt";
import type { PlainEntityType, TextEntity } from "./model";

const PLAIN: [new (args: { offset: number; length: number }) => Api.TypeMessageEntity, PlainEntityType][] = [
    [Api.MessageEntityMention, "mention"],
    [Api.MessageEntityHashtag, "hashtag"],
    [Api.MessageEntityBotCommand, "botCommand"],
    [Api.MessageEntityUrl, "url"],
    [Api.MessageEntityEmail, "email"],
    [Api.MessageEntityBold, "bold"],
    [Api.MessageEntityItalic, "italic"],
    [Api.MessageEntityCode, "code"],
    [Api.MessageEntityPhone, "phone"],
    [Api.MessageEntityCashtag, "cashtag"],
    [Api.MessageEntityUnderline, "underline"],
    [Api.MessageEntityStrike, "strike"],
    [Api.MessageEntityBankCard, "bankCard"],
    [Api.MessageEntitySpoiler, "spoiler"],
    [Api.MessageEntityTonAddress, "tonAddress"],
];

const PLAIN_CLASSES = new Map(PLAIN.map(([Class, type]) => [type, Class]));

function fromApiEntity(entity: Api.TypeMessageEntity): TextEntity | undefined {
    const { offset, length } = entity;
    for (const [Class, type] of PLAIN) {
        if (entity instanceof Class) return { type, offset, length };
    }
    if (entity instanceof Api.MessageEntityPre) return { type: "pre", offset, length, language: entity.language ?? "" };
    if (entity instanceof Api.MessageEntityTextUrl) return { type: "textUrl", offset, length, url: entity.url };
    if (entity instanceof Api.MessageEntityMentionName) {
        return { type: "mentionName", offset, length, userId: toNativeBigInt(entity.userId) };
    }
    if (entity instanceof Api.InputMessageEntityMentionName && entity.userId instanceof Api.InputUser) {
        return { type: "mentionName", offset, length, userId: toNativeBigInt(entity.userId.userId) };
    }
    if (entity instanceof Api.MessageEntityCustomEmoji) {
        return { type: "customEmoji", offset, length, documentId: toNativeBigInt(entity.documentId) };
    }
    if (entity instanceof Api.MessageEntityBlockquote) return { type: "blockquote", offset, length, collapsed: !!entity.collapsed };
    if (entity instanceof Api.MessageEntityFormattedDate) {
        const format = {
            relative: !!entity.relative,
            shortTime: !!entity.shortTime,
            longTime: !!entity.longTime,
            shortDate: !!entity.shortDate,
            longDate: !!entity.longDate,
            dayOfWeek: !!entity.dayOfWeek,
        };
        return { type: "formattedDate", offset, length, date: entity.date, format };
    }
    return undefined;
}

function toApiEntity(entity: TextEntity): Api.TypeMessageEntity | undefined {
    const { offset, length } = entity;
    switch (entity.type) {
        case "pre":
            return new Api.MessageEntityPre({ offset, length, language: entity.language });
        case "textUrl":
            return new Api.MessageEntityTextUrl({ offset, length, url: entity.url });
        case "mentionName":
            return new Api.MessageEntityMentionName({ offset, length, userId: bigInt(entity.userId.toString()) });
        case "customEmoji":
            return new Api.MessageEntityCustomEmoji({ offset, length, documentId: bigInt(entity.documentId.toString()) });
        case "blockquote":
            return new Api.MessageEntityBlockquote(entity.collapsed ? { offset, length, collapsed: true } : { offset, length });
        case "formattedDate":
            return new Api.MessageEntityFormattedDate({ offset, length, date: entity.date, ...entity.format });
        case "mediaTimestamp":
            return undefined;
    }
    const Class = PLAIN_CLASSES.get(entity.type);
    return Class && new Class({ offset, length });
}

export function fromApiEntities(entities: readonly Api.TypeMessageEntity[]): TextEntity[] {
    return entities.flatMap((entity) => fromApiEntity(entity) ?? []);
}

export function toApiEntities(entities: readonly TextEntity[]): Api.TypeMessageEntity[] {
    return entities.flatMap((entity) => toApiEntity(entity) ?? []);
}
