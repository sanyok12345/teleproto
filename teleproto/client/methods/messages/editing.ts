import { Api } from "../../../tl";
import type { DateLike, EntityLike, FileLike, MarkupLike, MessageIDLike } from "../../../define";
import { _EntityType, _entityType } from "../../../Helpers";
import { getInputMedia, getMessageId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import * as utils from "../../../Utils";
import { _prepareText } from "../messageParse";
import { _fileToMedia } from "../uploads";
import type { RichContent } from "../../../tl/custom/RichContent";
import { formatText, toRichMessage } from "./content";
import { deleteScheduledMessages } from "./scheduled";

/** Parameters for {@link TelegramClient.editMessage}. */
export interface EditMessageParams {
    /** The ID of the message to be edited, or an {@link Api.Message}: then its own text, entities and media become the new content. */
    message: Api.Message | number;
    /** The new text of the message. Does nothing if `message` is an {@link Api.Message}. */
    text?: string;
    /** See the {@link TelegramClient.parseMode} property for allowed values. Markdown parsing will be used by default. */
    parseMode?: any;
    /** A list of message formatting entities. When provided, `parseMode` is ignored. */
    formattingEntities?: Api.TypeMessageEntity[];
    /** Should the link preview be shown? */
    linkPreview?: boolean;
    /** The file that should replace the existing media in the message. Does nothing if `message` is an {@link Api.Message} with media. */
    file?: FileLike;
    /** Whether to send the given file as a document or not. */
    forceDocument?: boolean;
    /**
     * The button, row of buttons or grid of rows to be shown with the message, a keyboard, or your own {@link Api.TypeReplyMarkup}.
     * Works only if you have signed in as a bot. All the following limits apply together:
     * - There can be 100 buttons at most (any more are ignored).
     * - There can be 8 buttons per row at most (more are ignored).
     * - The maximum callback data per button is 64 bytes.
     * - The maximum data that can be embedded in total is just over 4 KB, shared between inline callback data and text.
     */
    buttons?: MarkupLike;
    /** If set, the message won't be edited immediately, and instead it will be scheduled to be automatically edited at a later time. */
    schedule?: DateLike;
    /** If true, media will be shown below the text instead of above. */
    invertMedia?: boolean;
    /** Repeat period (in seconds) for recurring scheduled messages. Requires `schedule`. */
    scheduleRepeatPeriod?: number;
    /** If editing a message inside a quick-reply shortcut, the ID of that shortcut. */
    quickReplyShortcutId?: number;
    /** New rich message content (Layer 228 page-block tree), or a {@link RichContent}. */
    richMessage?: Api.TypeInputRichMessage | RichContent;
}

/** @hidden */
export async function editMessage(
    client: TelegramClient,
    entity: EntityLike,
    {
        message, text, parseMode, formattingEntities, linkPreview = true, file, forceDocument, buttons, schedule, invertMedia, scheduleRepeatPeriod,
        quickReplyShortcutId, richMessage,
    }: EditMessageParams
) {
    if (typeof message === "number" && typeof text === "undefined" && !file && !schedule && !richMessage) {
        throw Error("You have to provide either file or text or schedule property.");
    }
    const peer = await client.getInputEntity(entity);
    const uploaded = file ? (await _fileToMedia(client, { file, forceDocument })).media : undefined;
    const original = message instanceof Api.Message ? message : undefined;
    if (!original && typeof message !== "number") {
        throw Error("editMessageParams.message must be either a number or a Api.Message type");
    }

    const [newText, entities] = original
        ? await _prepareText(client, original.message || "", original.entities ?? [])
        : await formatText(client, text, parseMode, formattingEntities);
    const replyMarkup = original && buttons == undefined ? original.replyMarkup : client.buildReplyMarkup(buttons);
    const hasFile = original?.media && !(original.media instanceof Api.MessageMediaWebPage);
    const media = hasFile ? getInputMedia(original.media, { forceDocument }) : uploaded;
    const place = { scheduleDate: schedule, scheduleRepeatPeriod, quickReplyShortcutId };
    if (original) place.quickReplyShortcutId ??= original.quickReplyShortcutId;
    if (original?.isScheduled) {
        place.scheduleDate ??= original.date;
        place.scheduleRepeatPeriod ??= original.scheduleRepeatPeriod;
    }

    const request = new Api.messages.EditMessage({
        peer,
        id: message instanceof Api.Message ? message.id : message,
        message: newText,
        noWebpage: !linkPreview,
        entities,
        media,
        replyMarkup,
        ...place,
        richMessage: toRichMessage(richMessage),
        invertMedia,
    });
    const result = await client.invoke(request);
    return client._getResponseMessage(request, result, peer) as Api.Message;
}

function idOfPosted(message: MessageIDLike): number {
    if (typeof message === "number") return message;
    const isMessage = message instanceof Api.Message || message instanceof Api.MessageService || message instanceof Api.MessageEmpty;
    if (!isMessage) throw new Error(`Cannot convert ${message} to an integer`);
    return message.id;
}

/** @hidden */
export async function deleteMessages(
    client: TelegramClient,
    entity: EntityLike | undefined,
    messageIds: MessageIDLike[],
    { revoke = true } = {}
) {
    const peer = entity && (await client.getInputEntity(entity));
    const channel = peer && _entityType(peer) === _EntityType.CHANNEL ? utils.getInputChannel(peer) : undefined;
    const posted: number[] = [];
    const scheduled: number[] = [];
    const quickReplies = new Map<number, number[]>();
    for (const message of messageIds) {
        if (message instanceof Api.Message && message.isScheduled) {
            scheduled.push(message.id);
        } else if (message instanceof Api.Message && message.quickReplyShortcutId) {
            const { id, quickReplyShortcutId } = message;
            quickReplies.set(quickReplyShortcutId, [...(quickReplies.get(quickReplyShortcutId) ?? []), id]);
        } else {
            posted.push(idOfPosted(message));
        }
    }
    if (scheduled.length) await deleteScheduledMessages(client, peer!, scheduled);
    for (const [shortcutId, id] of quickReplies) {
        await client.api.messages.deleteQuickReplyMessages({ shortcutId, id });
    }
    const requests = [...utils.chunks(posted)].map((id) =>
        channel ? client.api.channels.deleteMessages({ channel, id }) : client.api.messages.deleteMessages({ id, revoke })
    );
    return Promise.all(requests);
}

/** Parameters for {@link TelegramClient.pinMessage} and {@link TelegramClient.unpinMessage}. */
export interface UpdatePinMessageParams {
    /** Whether the pin should notify people. Unlike official clients, by default it does not. */
    notify?: boolean;
    /** Whether to pin only for yourself in a private chat. Unlike official clients, by default the message is pinned for both sides. */
    pmOneSide?: boolean;
    /** When unpinning all messages: only unpin within this forum topic (its top message ID). */
    topMsgId?: number;
    /** When unpinning all messages in your Saved Messages: only unpin messages saved from this peer. */
    savedPeerId?: EntityLike;
}

/** @hidden */
export async function pinMessage(
    client: TelegramClient,
    entity: EntityLike,
    message?: MessageIDLike,
    pinMessageParams?: UpdatePinMessageParams
) {
    return await _pin(
        client,
        entity,
        message,
        false,
        pinMessageParams?.notify,
        pinMessageParams?.pmOneSide,
        pinMessageParams
    );
}

/** @hidden */
export async function unpinMessage(
    client: TelegramClient,
    entity: EntityLike,
    message?: MessageIDLike,
    unpinMessageParams?: UpdatePinMessageParams
) {
    return await _pin(
        client,
        entity,
        message,
        true,
        unpinMessageParams?.notify,
        unpinMessageParams?.pmOneSide,
        unpinMessageParams
    );
}

/** @hidden */
export async function _pin(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike | undefined,
    unpin: boolean,
    notify: boolean = false,
    pmOneSide: boolean = false,
    params?: UpdatePinMessageParams
) {
    const id = getMessageId(message);
    if (!id) {
        return client.api.messages.unpinAllMessages({
            peer: entity,
            topMsgId: params?.topMsgId,
            savedPeerId: params?.savedPeerId ? await client.getInputEntity(params.savedPeerId) : undefined,
        });
    }
    const peer = await client.getInputEntity(entity);
    const request = new Api.messages.UpdatePinnedMessage({ silent: !notify, unpin, pmOneside: pmOneSide, peer, id });
    const result = await client.invoke(request);
    if (unpin || !("updates" in result)) return undefined;
    return client._getResponseMessage(request, result, peer) as Api.Message;
}
