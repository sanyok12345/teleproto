import { Api } from "../../../tl";
import type { DateLike, EntityLike, MessageIDLike } from "../../../define";
import { isArrayLike, type TotalList } from "../../../Helpers";
import type { TelegramClient } from "../../TelegramClient";
import * as utils from "../../../Utils";
import { _IDsIter } from "./IDsIter";
import { _MessagesIter } from "./MessagesIter";
import { collectMessages, messageIdOf } from "./messageObjects";

/** Parameters for {@link TelegramClient.iterMessages} and {@link TelegramClient.getMessages}. */
export interface IterMessagesParams {
    /**
     * Number of messages to be retrieved, all of them when left out.
     * More than 3000 messages take at least half a minute because of the limits of the API.
     */
    limit?: number;
    /** Offset date (messages previous to this date will be retrieved). Exclusive. */
    offsetDate?: DateLike;
    /** Offset message ID (only messages previous to the given ID will be retrieved). Exclusive. */
    offsetId: number;
    /** All the messages with a higher (newer) ID or equal to this will be excluded. */
    maxId: number;
    /** All the messages with a lower (older) ID or equal to this will be excluded. */
    minId: number;
    /** Additional message offset (all of the specified offsets + this offset = older messages). */
    addOffset: number;
    /** The string to be used as a search query. */
    search?: string;
    /** The filter to use when returning messages: {@link Api.InputMessagesFilterPhotos}, for instance, yields only messages containing photos. */
    filter?: Api.TypeMessagesFilter | Api.TypeMessagesFilter[];
    /** Only messages from this user will be returned. */
    fromUser?: EntityLike;
    /**
     * Wait time in seconds between requests, to avoid hitting a `FloodWaitError`.
     * Defaults to 1 second for more than 3000 messages, and to 10 seconds for more than 300 `ids`.
     */
    waitTime?: number;
    /**
     * ID or IDs of the messages to be returned, for instance to get the message with ID 123 from a channel.
     * Takes precedence over the rest, which is ignored if this is set, except `reverse` and `waitTime`.
     * If a message does not exist, `undefined` appears in its place.
     */
    ids?: number | number[] | Api.TypeInputMessage | Api.TypeInputMessage[];
    /**
     * If set to `true`, the messages are returned from oldest to newest instead of newest to oldest.
     * The meaning of `offsetId` and `offsetDate` is then reversed, although they are still exclusive,
     * and `minId` becomes equivalent to `offsetId` instead of `maxId`.
     * Cannot be used if both the entity and `ids` are left out.
     */
    reverse?: boolean;
    /**
     * If set to a message ID, the messages that reply to it are returned: the comments of a channel post, or a thread in a group.
     * Works only in broadcast channels and their linked supergroups, elsewhere it fails with `PEER_ID_INVALID`.
     * `filter` and `search` then have no effect, since Telegram's API doesn't support searching messages in replies.
     */
    replyTo?: number;
    /** Has no effect, use {@link TelegramClient.getScheduledMessages}. */
    scheduled: boolean;
    /** Restrict results to a forum topic by its top message ID (server-side search). */
    topMsgId?: number;
    /** When searching your Saved Messages, restrict results to messages originally sent by this peer. */
    savedPeerId?: EntityLike;
    /** Restricts global search to a community; leave the entity unspecified. */
    community?: EntityLike;
}

const IterMessagesDefaults = { offsetId: 0, maxId: 0, minId: 0, addOffset: 0, reverse: false };

/** @hidden */
export function iterMessages(
    client: TelegramClient,
    entity: EntityLike | undefined,
    options: Partial<IterMessagesParams>
) {
    const {
        limit, offsetDate, offsetId, maxId, minId, addOffset, search, filter, fromUser, waitTime, ids, reverse, replyTo, topMsgId,
        savedPeerId, community,
    } = { ...IterMessagesDefaults, ...options };
    const isNarrowed = [entity, ids, fromUser, replyTo, topMsgId, savedPeerId].some((value) => value !== undefined);
    if (community !== undefined && isNarrowed) {
        throw new Error("Community search requires global search without a peer, message IDs or thread filters");
    }
    if (ids) {
        const list = isArrayLike(ids) ? ids : [ids];
        return new _IDsIter(client, list.length, { reverse, waitTime }, { entity, ids: list });
    }
    return new _MessagesIter(client, limit, { waitTime, reverse }, {
        entity, offsetId, minId, maxId, fromUser, offsetDate, addOffset, filter, search, replyTo, topMsgId, savedPeerId, community,
    });
}

/** @hidden */
export async function getMessages(
    client: TelegramClient,
    entity: EntityLike | undefined,
    params: Partial<IterMessagesParams>
): Promise<TotalList<Api.Message>> {
    if (Object.keys(params).length === 1 && params.limit === undefined) {
        params.limit = params.minId === undefined && params.maxId === undefined ? undefined : 1;
    }
    const messages = client.iterMessages(entity, params);
    if (!params.ids || isArrayLike(params.ids)) return (await messages.collect()) as TotalList<Api.Message>;
    for await (const message of messages) return [message];
    return [];
}

/** @hidden */
export async function getCommentData(
    client: TelegramClient,
    entity: EntityLike,
    message: number | Api.Message
) {
    const msgId = messageIdOf(message);
    const result = await client.api.messages.getDiscussionMessage({
        peer: entity,
        msgId,
    });
    const root = result.messages.reduce((oldest, other) => (oldest.id < other.id ? oldest : other));
    const { peerId } = root;
    const chat = peerId instanceof Api.PeerChannel ? result.chats.find(({ id }) => id.eq(peerId.channelId)) : undefined;
    return { entity: utils.getInputPeer(chat), replyTo: root.id };
}

/** @hidden */
export async function getDiscussionMessage(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike
): Promise<Api.Message | undefined> {
    const peer = await client.getInputEntity(entity);
    const msgId = messageIdOf(message);
    const result = await client.api.messages.getDiscussionMessage({
        peer: peer,
        msgId: msgId,
    });
    const collected = collectMessages(client, result);
    if (!collected.length) {
        return undefined;
    }
    return collected.reduce((a, b) => (a.id < b.id ? a : b));
}

/**
 * Fetches the full content of a rich message whose delivery was truncated
 * (`richMessage.part` set).
 * @hidden
 */
export async function getRichMessage(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike
): Promise<Api.Message | undefined> {
    const peer = await client.getInputEntity(entity);
    const msgId = messageIdOf(message);
    const result = await client.api.messages.getRichMessage({
        peer: peer,
        id: msgId,
    });
    if (!("messages" in result)) {
        return undefined;
    }
    const collected = collectMessages(client, result);
    return collected.find((m) => m.id === msgId) ?? collected[0];
}
