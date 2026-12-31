import { EntityLike, MessageIDLike } from "../../../define";
import { unionId } from "../../../Helpers";
import { Api } from "../../../tl";
import { getMessageId, getReplyId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";

/** @hidden */
export function _toQuickReplyShortcut(
    shortcut: string | number | Api.TypeInputQuickReplyShortcut | undefined
): Api.TypeInputQuickReplyShortcut | undefined {
    if (typeof shortcut === "string") return new Api.InputQuickReplyShortcut({ shortcut });
    if (typeof shortcut === "number") return new Api.InputQuickReplyShortcutId({ shortcutId: shortcut });
    return shortcut ?? undefined;
}

function isInputReplyTo(replyTo: MessageIDLike | Api.TypeInputReplyTo | undefined): replyTo is Api.TypeInputReplyTo {
    return typeof replyTo === "object" && replyTo?.SUBCLASS_OF_ID === unionId("InputReplyTo");
}

/** @hidden */
export async function _toReplyObject(
    client: TelegramClient,
    replyTo: MessageIDLike | Api.TypeInputReplyTo | undefined,
    topMsgId?: number | Api.Message,
    quote?: {
        quoteText?: string;
        quoteEntities?: Api.TypeMessageEntity[];
        quoteOffset?: number;
        replyToPeerId?: EntityLike;
        quickReplyShortcut?: string | number | Api.TypeInputQuickReplyShortcut;
    }
): Promise<Api.TypeInputReplyTo | undefined> {
    if (isInputReplyTo(replyTo)) return replyTo;
    const messageId = getReplyId(replyTo, quote?.quickReplyShortcut);
    const threadId = getMessageId(topMsgId);
    const replyToMsgId = messageId ?? threadId;
    if (replyToMsgId == undefined) return undefined;
    return new Api.InputReplyToMessage({
        replyToMsgId,
        topMsgId: messageId == undefined ? undefined : threadId,
        quoteText: quote?.quoteText,
        quoteEntities: quote?.quoteEntities,
        quoteOffset: quote?.quoteOffset,
        replyToPeerId: quote?.replyToPeerId ? await client.getInputEntity(quote.replyToPeerId) : undefined,
    });
}
