import { Api } from "../../../tl";
import type { DateLike, EntityLike, FileLike, MarkupLike, MessageIDLike, MessageLike } from "../../../define";
import { isArrayLike, returnBigInt } from "../../../Helpers";
import { getMessageId, parseID } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import { _prepareText } from "../messageParse";
import { send } from "../../sending/send";
import type { BigInteger } from "big-integer";
import { _toQuickReplyShortcut, _toReplyObject, type SendFileInterface } from "../uploads";
import type { RichContent } from "../../../tl/custom/RichContent";
import { formatText, toRichMessage } from "./content";
import { getCommentData } from "./history";

const MAX_CHUNK_SIZE = 100;

/** Parameters for {@link TelegramClient.sendMessage}. */
export interface SendMessageParams {
    /**
     * The message to be sent, or another message object to resend as a copy.
     * The maximum length is 35,000 bytes or 4,096 characters: longer messages are not sliced automatically.
     */
    message?: MessageLike;
    /**
     * The message to reply to, or its ID.
     * Also accepts a raw {@link Api.TypeInputReplyTo} for full control (stories, monoforums, todo items).
     */
    replyTo?: number | Api.Message | Api.TypeInputReplyTo;
    /** Quoted part of the message being replied to. Requires `replyTo`. */
    quoteText?: string;
    /** Formatting entities of the quote. Offsets are relative to `quoteText`. */
    quoteEntities?: Api.TypeMessageEntity[];
    /** Offset of the quote within the original message (UTF-16 code units). */
    quoteOffset?: number;
    /** Chat where the quoted message was sent, for quoting messages from other chats. */
    replyToPeerId?: EntityLike;
    /** Optional attributes that override the inferred ones, like {@link Api.DocumentAttributeFilename}. */
    attributes?: Api.TypeDocumentAttribute[];
    /** See the {@link TelegramClient.parseMode} property for allowed values. Markdown parsing will be used by default. */
    parseMode?: any;
    /** A list of message formatting entities. When provided, `parseMode` is ignored. */
    formattingEntities?: Api.TypeMessageEntity[];
    /** Should the link preview be shown? */
    linkPreview?: boolean;
    /** Sends a message with a file attached (e.g. a photo, video, audio or document). The message may be empty. */
    file?: FileLike | FileLike[];
    /**
     * Optional JPEG thumbnail (for documents). Telegram ignores it unless it is a .jpg file, small in dimensions and in disk size:
     * successful thumbnails were files below 20 kB and 320x320 px.
     * Telegram also needs the dimensions of the underlying media, given through `attributes` with {@link Api.DocumentAttributeVideo}.
     */
    thumb?: FileLike;
    /** Whether to send the given file as a document or not. */
    forceDocument?: boolean;
    /** Whether the existing draft should be cleared or not. */
    clearDraft?: boolean;
    /**
     * The button, row of buttons or grid of rows to be shown with the message, a keyboard, or your own {@link Api.TypeReplyMarkup}.
     * Works only if you have signed in as a bot. All the following limits apply together:
     * - There can be 100 buttons at most (any more are ignored).
     * - There can be 8 buttons per row at most (more are ignored).
     * - The maximum callback data per button is 64 bytes.
     * - The maximum data that can be embedded in total is just over 4 KB, shared between inline callback data and text.
     */
    buttons?: MarkupLike;
    /** Whether to send the message without notifying people. Defaults to `false`. */
    silent?: boolean;
    /**
     * Whether the sent video supports streaming or not.
     * Telegram recognizes as streamable only some formats like MP4: convert others, like AVI or MKV, before sending.
     * Unsupported formats fail with `VIDEO_CONTENT_TYPE_INVALID`.
     */
    supportStreaming?: boolean;
    /** If set, the message won't send immediately, and instead it will be scheduled to be automatically sent at a later time. */
    schedule?: DateLike;
    noforwards?: boolean;
    /**
     * Similar to `replyTo`, but replies in the linked group of a broadcast channel instead: leaves a comment to the specified message.
     * Takes precedence over `replyTo`. If there is no linked chat, `MSG_ID_INVALID` is thrown.
     */
    commentTo?: number | Api.Message;
    /** Used for threads to reply to a specific thread */
    topMsgId?: number | Api.Message;
    /** Send the message as a specific entity (channel/user). */
    sendAs?: EntityLike;
    /** Message effect ID (animation/visual effect). */
    effect?: BigInteger;
    /** If true, media will be shown below the text instead of above. */
    invertMedia?: boolean;
    /** Send this message as a background message. */
    background?: boolean;
    /** Whether the order of the user's sticker sets should be updated when a sticker is sent. */
    updateStickersetsOrder?: boolean;
    /** Bots only: if set, allows sending up to 1000 messages per second past the flood limits, at a Stars cost. */
    allowPaidFloodskip?: boolean;
    /** Stars to pay for sending a paid message, when the recipient charges for messages. */
    allowPaidStars?: BigInteger;
    /** Repeat period (in seconds) for recurring scheduled messages. Requires `schedule`. */
    scheduleRepeatPeriod?: number;
    /** Add the message to a quick-reply shortcut instead of sending it. A shortcut name, shortcut ID, or a raw {@link Api.TypeInputQuickReplyShortcut}. */
    quickReplyShortcut?: string | number | Api.TypeInputQuickReplyShortcut;
    /** Suggested-post metadata for direct-messages channels. */
    suggestedPost?: Api.TypeSuggestedPost;
    /**
     * Rich message content (Layer 228): tables, headings, lists, inline media. Only for plain text messages.
     * Build it with {@link RichContent}, or with the `Rich` helpers: `Rich.markdown("# hi")` and `Rich.html("<h1>hi</h1>")` (server-side parsing),
     * or `Rich.blocks([...])`.
     */
    richMessage?: Api.TypeInputRichMessage | RichContent;
}

async function sendText(
    client: TelegramClient,
    content: Partial<Api.messages.SendMessage>,
    options: Omit<SendFileInterface, "file">,
    richMessage: SendMessageParams["richMessage"]
): Promise<Api.Message> {
    const { sendAs } = options;
    const request = new Api.messages.SendMessage({
        ...content,
        scheduleDate: options.scheduleDate,
        scheduleRepeatPeriod: options.scheduleRepeatPeriod,
        noforwards: options.noforwards,
        background: options.background,
        updateStickersetsOrder: options.updateStickersetsOrder,
        allowPaidFloodskip: options.allowPaidFloodskip,
        allowPaidStars: options.allowPaidStars,
        quickReplyShortcut: _toQuickReplyShortcut(options.quickReplyShortcut),
        suggestedPost: options.suggestedPost,
        richMessage: toRichMessage(richMessage),
        sendAs: sendAs ? await client.getInputEntity(sendAs) : undefined,
        effect: options.effect,
        invertMedia: options.invertMedia,
    });
    const [sent] = await send(client, request);
    return sent!;
}

/** @hidden */
export async function sendMessage(
    client: TelegramClient,
    entity: EntityLike,
    {
        message, replyTo, attributes, parseMode, formattingEntities, linkPreview = true, file, thumb, forceDocument, clearDraft, buttons, silent,
        supportStreaming, schedule, noforwards, commentTo, topMsgId, sendAs, effect, invertMedia, background, updateStickersetsOrder,
        allowPaidFloodskip, allowPaidStars, scheduleRepeatPeriod, quickReplyShortcut, suggestedPost, richMessage,
        quoteText, quoteEntities, quoteOffset, replyToPeerId,
    }: SendMessageParams = {}
) {
    const options = {
        scheduleDate: schedule, scheduleRepeatPeriod, clearDraft, noforwards, background, updateStickersetsOrder, allowPaidFloodskip, allowPaidStars,
        suggestedPost, sendAs, effect, invertMedia, topMsgId, quickReplyShortcut, quoteText, quoteEntities, quoteOffset, replyToPeerId,
    };
    if (file) {
        const caption = typeof message === "string" ? message : message ? message.message : "";
        return client.sendFile(entity, {
            ...options, file, caption, replyTo, commentTo, parseMode, formattingEntities, attributes, thumb, forceDocument, silent, buttons,
            supportsStreaming: supportStreaming,
        });
    }

    const chat = await client.getInputEntity(entity);
    const target = commentTo == undefined ? { entity: chat, replyTo } : await getCommentData(client, chat, commentTo);
    const replyObject = await _toReplyObject(client, target.replyTo, topMsgId, options);
    if (message instanceof Api.Message) {
        const { media } = message;
        const hasPreview = media instanceof Api.MessageMediaWebPage;
        const replyMarkup = buttons == undefined ? message.replyMarkup : client.buildReplyMarkup(buttons);
        const isSilent = silent ?? message.silent;
        if (media && !hasPreview) {
            return client.sendFile(target.entity, {
                ...options, file: media, caption: message.message, formattingEntities: message.entities ?? [], replyTo: target.replyTo,
                silent: isSilent, buttons: replyMarkup,
            });
        }
        const [text, entities] = await _prepareText(client, message.message || "", message.entities ?? []);
        const content = {
            peer: target.entity, message: text, silent: isSilent, replyTo: replyObject, replyMarkup, entities, clearDraft, noWebpage: !hasPreview,
        };
        return sendText(client, content, options, richMessage);
    }
    const [text, entities] = await formatText(client, message && message.toString(), parseMode, formattingEntities);
    if (!text && !richMessage) throw new Error("The message cannot be empty unless a file is provided");
    const replyMarkup = client.buildReplyMarkup(buttons);
    const content = {
        peer: target.entity, message: text || "", entities, noWebpage: !linkPreview, replyTo: replyObject, clearDraft, silent, replyMarkup,
    };
    return sendText(client, content, options, richMessage);
}

/** Parameters for {@link TelegramClient.forwardMessages}. */
export interface ForwardMessagesParams {
    /** The message(s) to forward, or their integer IDs. */
    messages: MessageIDLike | MessageIDLike[];
    /** The chat the messages are in. Must be specified if they are integer IDs and not instances of {@link Api.Message}. */
    fromPeer: EntityLike;
    /** Whether to send without a notification sound. Defaults to `false`. */
    silent?: boolean;
    /** If set, the message(s) won't forward immediately, and instead they will be scheduled to be automatically sent at a later time. */
    schedule?: DateLike;
    dropAuthor?: boolean;
    noforwards?: boolean;
    /** Used for threads to reply to a specific thread */
    topMsgId?: number | Api.Message;
    /** Send the forwarded message as a specific entity (channel/user). */
    sendAs?: EntityLike;
    /** Message effect ID (animation/visual effect). */
    effect?: BigInteger;
    /** If true, drop media captions when forwarding. */
    dropMediaCaptions?: boolean;
    /** If true, forward the game score along with the message. */
    withMyScore?: boolean;
    /** Send the forward as a background message. */
    background?: boolean;
    /** Bots only: if set, allows sending up to 1000 messages per second past the flood limits, at a Stars cost. */
    allowPaidFloodskip?: boolean;
    /** Stars to pay for sending a paid message, when the recipient charges for messages. */
    allowPaidStars?: BigInteger;
    /** Start playback timestamp (in seconds) for the forwarded video. */
    videoTimestamp?: number;
    /** Repeat period (in seconds) for recurring scheduled messages. Requires `schedule`. */
    scheduleRepeatPeriod?: number;
    /** Add the forward to a quick-reply shortcut instead of sending it. A shortcut name, shortcut ID, or a raw {@link Api.TypeInputQuickReplyShortcut}. */
    quickReplyShortcut?: string | number | Api.TypeInputQuickReplyShortcut;
    /** Suggested-post metadata for direct-messages channels. */
    suggestedPost?: Api.TypeSuggestedPost;
    /** Send the forwarded messages as a reply to this message. Accepts a message ID, a Message, or a raw {@link Api.TypeInputReplyTo}. */
    replyTo?: number | Api.Message | Api.TypeInputReplyTo;
}

function sourceOf(message: MessageIDLike, fromPeerId: string | undefined): string {
    if (message instanceof Api.Message) return String(message.chatId);
    if (!parseID(String(message))) throw new Error(`Cannot forward ${message}`);
    if (fromPeerId === undefined) throw new Error("fromPeer must be given if integer IDs are used");
    return fromPeerId;
}

function toForwardBatches(messages: MessageIDLike[], fromPeerId: string | undefined): MessageIDLike[][] {
    const batches: MessageIDLike[][] = [];
    let source: string | undefined;
    for (const message of messages) {
        const next = sourceOf(message, fromPeerId);
        if (next !== source || batches[batches.length - 1].length === MAX_CHUNK_SIZE) batches.push([]);
        batches[batches.length - 1].push(message);
        source = next;
    }
    return batches;
}

function starsForBatch(batch: MessageIDLike[], stars: BigInteger | undefined): BigInteger | undefined {
    const objects = batch.filter((message) => message instanceof Api.Message).length;
    const hasIds = objects < batch.length;
    return stars && returnBigInt(stars).multiply(objects + (hasIds ? 1 : 0));
}

/** @hidden */
export async function forwardMessages(
    client: TelegramClient,
    entity: EntityLike,
    {
        messages, fromPeer, silent, schedule, noforwards, dropAuthor, topMsgId, sendAs, effect, dropMediaCaptions, withMyScore, background,
        allowPaidFloodskip, allowPaidStars, videoTimestamp, scheduleRepeatPeriod, quickReplyShortcut, suggestedPost, replyTo,
    }: ForwardMessagesParams & { topMsgId?: number | Api.Message }
) {
    const list = isArrayLike<MessageIDLike>(messages) ? messages : [messages];
    const toPeer = await client.getInputEntity(entity);
    const source = fromPeer && (await client.getInputEntity(fromPeer));
    const sourceId = source ? await client.getPeerId(source) : undefined;

    const sent: (Api.Message | undefined)[] = [];
    for (const batch of toForwardBatches(list, sourceId)) {
        const [first] = batch;
        const request = new Api.messages.ForwardMessages({
            fromPeer: first instanceof Api.Message ? await first.getInputChat() : source,
            id: batch.map((message) => getMessageId(message)!),
            toPeer,
            silent,
            scheduleDate: schedule,
            scheduleRepeatPeriod,
            noforwards,
            dropAuthor,
            topMsgId: topMsgId ? getMessageId(topMsgId) : undefined,
            replyTo: await _toReplyObject(client, replyTo, undefined, { quickReplyShortcut }),
            sendAs: sendAs ? await client.getInputEntity(sendAs) : undefined,
            effect,
            dropMediaCaptions,
            withMyScore,
            background,
            allowPaidFloodskip,
            allowPaidStars: starsForBatch(batch, allowPaidStars),
            videoTimestamp,
            quickReplyShortcut: _toQuickReplyShortcut(quickReplyShortcut),
            suggestedPost,
        });
        sent.push(...await send(client, request));
    }
    return sent as Api.Message[];
}

/** @hidden */
export async function copyMessages(
    client: TelegramClient,
    entity: EntityLike,
    params: Omit<ForwardMessagesParams, "dropAuthor">
) {
    return forwardMessages(client, entity, { ...params, dropAuthor: true });
}
