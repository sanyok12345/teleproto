import { Api } from "../../../tl";
import type { EntityLike, MessageIDLike } from "../../../define";
import { _EntityType, _entityType } from "../../../Helpers";
import { getMessageId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import * as utils from "../../../Utils";
import { messageIdOf } from "./messageObjects";

/** Parameters for {@link TelegramClient.markAsRead}. */
export interface MarkAsReadParams {
    /** Up to which message ID the chat is marked as read. Has priority over the `message` parameter. */
    maxId?: number;
    /**
     * Whether the mention badge should be cleared (so that there are no more mentions) for the given entity.
     * If neither a message nor `maxId` is provided, this is the only action taken.
     */
    clearMentions?: boolean;
    /** When clearing mentions: only clear within this forum topic (its top message ID). */
    topMsgId?: number;
}

function newestId(message: MessageIDLike | MessageIDLike[] | undefined): number {
    if (!message) return 0;
    if (Array.isArray(message)) return Math.max(...message.map((item) => getMessageId(item)!));
    return getMessageId(message)!;
}

/** @hidden */
export async function markAsRead(
    client: TelegramClient,
    entity: EntityLike,
    message?: MessageIDLike | MessageIDLike[],
    markAsReadParams?: MarkAsReadParams
): Promise<boolean> {
    const givenId = markAsReadParams?.maxId;
    const maxId = givenId === undefined ? newestId(message) : givenId || 0;
    const peer = await client.getInputEntity(entity);
    if (markAsReadParams?.clearMentions) {
        await client.invoke(new Api.messages.ReadMentions({ peer, topMsgId: markAsReadParams.topMsgId }));
        if (givenId === undefined && message === undefined) return true;
    }
    if (_entityType(peer) === _EntityType.CHANNEL) {
        return client.api.channels.readHistory({ channel: utils.getInputChannel(peer), maxId });
    }
    await client.api.messages.readHistory({ peer, maxId });
    return true;
}

/** @hidden */
export async function getMessagesViews(
    client: TelegramClient,
    entity: EntityLike,
    ids: number | number[],
    increment: boolean = false
): Promise<Api.messages.MessageViews> {
    const peer = await client.getInputEntity(entity);
    return client.api.messages.getMessagesViews({
        peer: peer,
        id: Array.isArray(ids) ? ids : [ids],
        increment: increment,
    });
}

/** @hidden */
export async function getOutboxReadDate(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike
): Promise<Api.TypeOutboxReadDate> {
    const peer = await client.getInputEntity(entity);
    const msgId = messageIdOf(message);
    return client.api.messages.getOutboxReadDate({
        peer: peer,
        msgId: msgId,
    });
}

/** @hidden */
export async function getMessageReadParticipants(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike
): Promise<Api.TypeReadParticipantDate[]> {
    const peer = await client.getInputEntity(entity);
    const msgId = messageIdOf(message);
    return client.api.messages.getMessageReadParticipants({
        peer: peer,
        msgId: msgId,
    });
}
