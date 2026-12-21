import type { EntityType, PlainEntityType, TextEntity, TextRange } from "../model";
import { removeIntersectingEntities } from "../normalize/nesting";
import { sortEntities } from "../rules";
import { findBankCardNumbers } from "./bankCards";
import { findBotCommands } from "./botCommands";
import { findCashtags } from "./cashtags";
import { findHashtags } from "./hashtags";
import { findMediaTimestamps } from "./mediaTimestamps";
import { findMentions } from "./mentions";
import { findTgUrls } from "./tgUrls";
import { findTonAddresses } from "./tonAddresses";
import { findUrls } from "./urls";

export {
    findBankCardNumbers,
    findBotCommands,
    findCashtags,
    findHashtags,
    findMediaTimestamps,
    findMentions,
    findTgUrls,
    findTonAddresses,
    findUrls,
};
export { isEmailAddress } from "./urls";
export type { FoundUrl } from "./urls";
export type { MediaTimestamp } from "./mediaTimestamps";

export interface FindEntitiesOptions {
    readonly botCommands?: boolean;
    readonly mediaTimestamps?: boolean;
}

function entity(type: PlainEntityType, { offset, length }: TextRange): TextEntity {
    return { type, offset, length };
}

function entities(type: PlainEntityType, ranges: readonly TextRange[]): TextEntity[] {
    return ranges.map((range) => entity(type, range));
}

function mediaTimestampEntities(text: string): TextEntity[] {
    return findMediaTimestamps(text).map(({ range, timestamp }): TextEntity => ({ type: "mediaTimestamp", ...range, timestamp }));
}

function nonIntersecting(found: TextEntity[]): TextEntity[] {
    return removeIntersectingEntities(sortEntities(found));
}

export function findEntities(text: string, options: FindEntitiesOptions = {}): TextEntity[] {
    const { botCommands = true, mediaTimestamps = true } = options;
    return nonIntersecting([
        ...entities("mention", findMentions(text)),
        ...(botCommands ? entities("botCommand", findBotCommands(text)) : []),
        ...entities("hashtag", findHashtags(text)),
        ...entities("cashtag", findCashtags(text)),
        ...entities("bankCard", findBankCardNumbers(text)),
        ...entities("tonAddress", findTonAddresses(text)),
        ...entities("url", findTgUrls(text)),
        ...findUrls(text).map(({ range, email }) => entity(email ? "email" : "url", range)),
        ...(mediaTimestamps ? mediaTimestampEntities(text) : []),
    ]);
}

export function findMediaTimestampEntities(text: string): TextEntity[] {
    return nonIntersecting(mediaTimestampEntities(text));
}

export function isFoundEntityType(type: EntityType, options: FindEntitiesOptions = {}): boolean {
    switch (type) {
        case "mention":
        case "hashtag":
        case "cashtag":
        case "phone":
        case "bankCard":
        case "url":
        case "email":
        case "tonAddress":
            return true;
        case "botCommand":
            return options.botCommands ?? true;
        case "mediaTimestamp":
            return options.mediaTimestamps ?? true;
        default:
            return false;
    }
}
