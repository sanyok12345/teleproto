import type { EntityType, TextEntity } from "./model";

export const MAX_TEXT_BYTES = 35000;
export const MAX_ENTITY_RANGE = 1000000;
export const MAX_USER_ID = 2n ** 40n - 1n;

const BITS: Record<EntityType, number> = {
    mention: 0,
    hashtag: 1,
    botCommand: 2,
    url: 3,
    email: 4,
    bold: 5,
    italic: 6,
    code: 7,
    pre: 8,
    textUrl: 10,
    mentionName: 11,
    cashtag: 12,
    phone: 13,
    underline: 14,
    strike: 15,
    blockquote: 16,
    bankCard: 17,
    mediaTimestamp: 18,
    spoiler: 19,
    customEmoji: 20,
    formattedDate: 22,
    tonAddress: 23,
};

const PRE_CODE_BIT = 9;
const EXPANDABLE_BLOCKQUOTE_BIT = 21;

const PRIORITIES = [50, 50, 50, 50, 50, 90, 91, 20, 11, 10, 49, 49, 50, 50, 92, 93, 0, 50, 50, 94, 99, 0, 30, 50];

const mask = (...bits: number[]) => bits.reduce((value, bit) => value | (1 << bit), 0);

export const SPLITTABLE_MASK = mask(BITS.bold, BITS.italic, BITS.underline, BITS.strike, BITS.spoiler);
export const BLOCKQUOTE_MASK = mask(BITS.blockquote, EXPANDABLE_BLOCKQUOTE_BIT);
export const CONTINUOUS_MASK = mask(
    BITS.mention,
    BITS.hashtag,
    BITS.botCommand,
    BITS.url,
    BITS.email,
    BITS.textUrl,
    BITS.mentionName,
    BITS.cashtag,
    BITS.phone,
    BITS.bankCard,
    BITS.mediaTimestamp,
    BITS.customEmoji,
    BITS.tonAddress
);
export const PRE_MASK = mask(BITS.code, BITS.pre, PRE_CODE_BIT, BITS.formattedDate);
export const USER_MASK =
    SPLITTABLE_MASK | BLOCKQUOTE_MASK | mask(BITS.textUrl, BITS.mentionName, BITS.customEmoji) | PRE_MASK;

export const SPLITTABLE_TYPES = ["bold", "italic", "underline", "strike", "spoiler"] as const;
export type SplittableType = (typeof SPLITTABLE_TYPES)[number];

export function typeBit(entity: TextEntity): number {
    if (entity.type === "pre" && entity.language) return PRE_CODE_BIT;
    if (entity.type === "blockquote" && entity.collapsed) return EXPANDABLE_BLOCKQUOTE_BIT;
    return BITS[entity.type];
}

export function typeMask(entity: TextEntity): number {
    return 1 << typeBit(entity);
}

export function isSplittable(entity: TextEntity): entity is TextEntity & { type: SplittableType } {
    return (typeMask(entity) & SPLITTABLE_MASK) !== 0;
}

export function isBlockquote(entity: TextEntity): boolean {
    return (typeMask(entity) & BLOCKQUOTE_MASK) !== 0;
}

export function isContinuous(entity: TextEntity): boolean {
    return (typeMask(entity) & CONTINUOUS_MASK) !== 0;
}

export function isPre(entity: TextEntity): boolean {
    return (typeMask(entity) & PRE_MASK) !== 0;
}

export function isUserEntity(entity: TextEntity): boolean {
    return (typeMask(entity) & USER_MASK) !== 0;
}

export function splittableIndex(type: SplittableType): number {
    return SPLITTABLE_TYPES.indexOf(type);
}

export function priority(entity: TextEntity): number {
    return PRIORITIES[typeBit(entity)];
}

export function compareEntities(a: TextEntity, b: TextEntity): number {
    if (a.offset !== b.offset) return a.offset - b.offset;
    if (a.length !== b.length) return b.length - a.length;
    return priority(a) - priority(b);
}

export function isSorted(entities: readonly TextEntity[]): boolean {
    for (let i = 1; i < entities.length; i++) {
        if (compareEntities(entities[i], entities[i - 1]) < 0) return false;
    }
    return true;
}

export function sortEntities(entities: TextEntity[]): TextEntity[] {
    return isSorted(entities) ? entities : entities.sort(compareEntities);
}

export function hasValidArgument(entity: TextEntity): boolean {
    switch (entity.type) {
        case "textUrl":
            return entity.url !== "";
        case "mentionName":
            return entity.userId > 0n && entity.userId <= MAX_USER_ID;
        case "customEmoji":
            return entity.documentId !== 0n;
        case "formattedDate":
            return entity.date > 0;
        default:
            return true;
    }
}

export function entityEnd(entity: TextEntity): number {
    return entity.offset + entity.length;
}

export function withRange<T extends TextEntity>(entity: T, offset: number, length: number): T {
    return { ...entity, offset, length };
}
