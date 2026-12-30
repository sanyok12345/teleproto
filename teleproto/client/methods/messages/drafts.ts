import { Api } from "../../../tl";
import type { EntityLike } from "../../../define";
import type { TelegramClient } from "../../TelegramClient";
import { _parseMessageText, _prepareText } from "../messageParse";
import type { BigInteger } from "big-integer";
import { _toReplyObject } from "../uploads";
import type { RichContent } from "../../../tl/custom/RichContent";
import { toRichMessage } from "./content";

/** Interface for saving a draft with {@link TelegramClient.saveDraft}. */
export interface SaveDraftParams {
    /** The draft text. An empty string (the default) clears the draft. */
    message?: string;
    /** See the {@link TelegramClient.parseMode} property for allowed values. */
    parseMode?: any;
    /** A list of message formatting entities. When provided, `parseMode` is ignored. */
    formattingEntities?: Api.TypeMessageEntity[];
    /** Should the link preview be shown? */
    linkPreview?: boolean;
    /** The message to reply to. Accepts a message ID, a Message, or a raw {@link Api.TypeInputReplyTo}. */
    replyTo?: number | Api.Message | Api.TypeInputReplyTo;
    /** Quoted part of the message being replied to. Requires `replyTo`. */
    quoteText?: string;
    /** Formatting entities of the quote. */
    quoteEntities?: Api.TypeMessageEntity[];
    /** Offset of the quote within the original message. */
    quoteOffset?: number;
    /** Chat where the quoted message was sent, for quoting messages from other chats. */
    replyToPeerId?: EntityLike;
    /** Used for threads to save the draft in a specific topic. */
    topMsgId?: number | Api.Message;
    /** If true, media will be shown below the text instead of above. */
    invertMedia?: boolean;
    /** Media attached to the draft. */
    media?: Api.TypeInputMedia;
    /** Message effect ID (animation/visual effect). */
    effect?: BigInteger;
    /** Suggested-post metadata for direct-messages channels. */
    suggestedPost?: Api.TypeSuggestedPost;
    /** Rich message content (Layer 228). Build it with {@link RichContent} or the `Rich` helpers (`Rich.markdown`, `Rich.html`, `Rich.blocks`). */
    richMessage?: Api.TypeInputRichMessage | RichContent;
}

function toDraftText(
    client: TelegramClient,
    { message, formattingEntities, parseMode }: SaveDraftParams
): Promise<[string, Api.TypeMessageEntity[]?]> {
    if (!message) return Promise.resolve(["", formattingEntities]);
    if (formattingEntities == undefined) return _parseMessageText(client, message, parseMode);
    return _prepareText(client, message, formattingEntities, { trim: false });
}

/** @hidden */
export async function saveDraft(
    client: TelegramClient,
    entity: EntityLike,
    params: SaveDraftParams = {}
): Promise<boolean> {
    const peer = await client.getInputEntity(entity);
    const [message, entities] = await toDraftText(client, params);
    const replyTo = await _toReplyObject(client, params.replyTo, params.topMsgId, {
        quoteText: params.quoteText,
        quoteEntities: params.quoteEntities,
        quoteOffset: params.quoteOffset,
        replyToPeerId: params.replyToPeerId,
    });
    return client.invoke(
        new Api.messages.SaveDraft({
            peer,
            message,
            entities,
            noWebpage: params.linkPreview === undefined ? undefined : !params.linkPreview,
            replyTo,
            invertMedia: params.invertMedia,
            media: params.media,
            effect: params.effect,
            suggestedPost: params.suggestedPost,
            richMessage: toRichMessage(params.richMessage),
        })
    );
}

/** @hidden */
export async function clearDraft(client: TelegramClient, entity: EntityLike) {
    return saveDraft(client, entity, {});
}

/** @hidden */
export async function clearAllDrafts(client: TelegramClient): Promise<boolean> {
    return client.api.messages.clearAllDrafts({});
}
