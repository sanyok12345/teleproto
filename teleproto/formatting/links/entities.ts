import { ifValid } from "../FormattingError";
import type { TextEntity, TextRange } from "../model";
import { MAX_USER_ID } from "../rules";
import { linkCustomEmojiId, linkFormattedDate, linkUserId } from "./tgLinks";
import { checkedLink } from "./url";

export function linkEntity({ offset, length }: TextRange, link: string): TextEntity | undefined {
    const userId = linkUserId(link);
    if (userId !== undefined && userId > 0n && userId <= MAX_USER_ID) return { type: "mentionName", offset, length, userId };
    const url = checkedLink(link);
    return url ? { type: "textUrl", offset, length, url } : undefined;
}

export function emojiOrDateEntity({ offset, length }: TextRange, link: string): TextEntity | undefined {
    const documentId = ifValid(() => linkCustomEmojiId(link));
    if (documentId !== undefined) return { type: "customEmoji", offset, length, documentId };
    const date = ifValid(() => linkFormattedDate(link));
    return date && { type: "formattedDate", offset, length, ...date };
}
