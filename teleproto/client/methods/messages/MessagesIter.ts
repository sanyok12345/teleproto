import { Api } from "../../../tl";
import type { DateLike, EntityLike, MessageIDLike } from "../../../define";
import { RequestIter } from "../../../requestIter";
import { generateRandomBigInt } from "../../../Helpers";
import * as utils from "../../../Utils";
import { collectEntities } from "../../updates/updateKinds";
import bigInt = require("big-integer");
import { finishMessage } from "./messageObjects";

const MAX_CHUNK_SIZE = 100;
const MESSAGES_WITHOUT_PAUSE = 3000;
const MESSAGES_PAUSE_S = 1;

interface MessageIterParams {
    entity: EntityLike;
    offsetId: number;
    minId: number;
    maxId: number;
    fromUser?: EntityLike;
    offsetDate: DateLike;
    addOffset: number;
    filter: any;
    search: string;
    replyTo: MessageIDLike;
    topMsgId?: number;
    savedPeerId?: EntityLike;
    community?: EntityLike;
}

type Bounds = Pick<MessageIterParams, "offsetId" | "minId" | "maxId" | "offsetDate">;
type Offsets = Pick<MessageIterParams, "offsetId" | "offsetDate" | "addOffset">;
type Query = Pick<MessageIterParams, "search" | "filter" | "fromUser" | "topMsgId" | "savedPeerId">;

function firstOffsetId({ offsetId, minId, maxId, offsetDate }: Bounds, reverse?: boolean): number | undefined {
    const start = Math.max(offsetId, reverse ? minId : maxId);
    const end = reverse ? maxId : minId;
    const distance = reverse ? end - start : start - end;
    if (start && end && distance <= 1) return undefined;
    if (!reverse) return start;
    if (start) return start + 1;
    return offsetDate ? start : 1;
}

function historyRequest(peer: Api.TypeInputPeer, { offsetId, offsetDate, addOffset }: Offsets) {
    return new Api.messages.GetHistory({
        peer,
        limit: 1,
        offsetDate: offsetDate ?? 0,
        offsetId,
        minId: 0,
        maxId: 0,
        addOffset,
        hash: bigInt.zero,
    });
}

function repliesRequest(peer: Api.TypeInputPeer, msgId: MessageIDLike, { offsetId, offsetDate, addOffset }: Offsets) {
    return new Api.messages.GetReplies({
        peer,
        msgId,
        offsetId,
        offsetDate: offsetDate ?? 0,
        addOffset,
        limit: 0,
        maxId: 0,
        minId: 0,
        hash: bigInt.zero,
    });
}

function searchRequest(
    peer: Api.TypeInputPeer,
    { offsetId, offsetDate, addOffset }: Offsets,
    { search, filter, fromUser, topMsgId, savedPeerId }: Query
) {
    return new Api.messages.Search({
        peer,
        q: search || "",
        filter: typeof filter === "function" ? new filter() : filter,
        minDate: 0,
        maxDate: offsetDate ?? 0,
        offsetId,
        addOffset,
        limit: 0,
        maxId: 0,
        minId: 0,
        hash: generateRandomBigInt(),
        fromId: fromUser,
        topMsgId,
        savedPeerId,
    });
}

function globalSearchRequest(community: Api.TypeInputChannel | undefined, { offsetId, offsetDate }: Offsets, { search, filter }: Query) {
    return new Api.messages.SearchGlobal({
        community,
        q: search || "",
        filter: typeof filter === "function" ? new filter() : filter,
        minDate: 0,
        maxDate: offsetDate ?? 0,
        offsetRate: 0,
        offsetPeer: new Api.InputPeerEmpty(),
        offsetId,
        limit: 1,
    });
}

function totalOf(page: Api.messages.TypeMessages): number {
    return "count" in page ? page.count : page.messages.length;
}

/**
 * Async iterator over messages in a chat.
 *
 * Fetches messages in chunks from the Telegram API, supporting forward/reverse
 * iteration, date offsets, sender filtering, text search, and reply threading.
 * Used internally by `iterMessages` / `getMessages`.
 * @internal
 */
export class _MessagesIter extends RequestIter {
    entity?: Api.TypeInputPeer;
    request?:
        | Api.messages.SearchGlobal
        | Api.messages.GetReplies
        | Api.messages.GetHistory
        | Api.messages.Search;
    addOffset?: number;
    maxId?: number;
    minId?: number;
    lastId?: number;
    private received = 0;

    async _init({
        entity, offsetId, minId, maxId, fromUser, offsetDate, addOffset, filter, search, replyTo, topMsgId, savedPeerId, community,
    }: MessageIterParams) {
        const { client, reverse } = this;
        this.entity = entity ? await client.getInputEntity(entity) : undefined;
        if (!entity && reverse) throw new Error("Cannot reverse global search");
        const start = firstOffsetId({ offsetId, minId, maxId, offsetDate }, reverse);
        if (start === undefined) return true;
        const sender = fromUser && (await client.getInputEntity(fromUser));
        if (!this.entity && sender) this.entity = new Api.InputPeerEmpty();

        const offsets = { offsetId: start, offsetDate, addOffset };
        const query = { search, filter: filter || new Api.InputMessagesFilterEmpty(), fromUser: sender, topMsgId };
        const isFiltered = !(query.filter instanceof Api.InputMessagesFilterEmpty);
        if (!this.entity) {
            const channel = community === undefined ? undefined : utils.getInputChannel(await client.getInputEntity(community));
            this.request = globalSearchRequest(channel, offsets, query);
        } else if (replyTo !== undefined) {
            this.request = repliesRequest(this.entity, replyTo, offsets);
        } else if (isFiltered || [search, sender, topMsgId, savedPeerId].some((value) => value !== undefined)) {
            const savedPeer = savedPeerId ? await client.getInputEntity(savedPeerId) : undefined;
            this.request = searchRequest(this.entity, offsets, { ...query, savedPeerId: savedPeer });
            if (isFiltered && offsetDate && !search && !start) {
                for await (const message of client.iterMessages(this.entity, { limit: 1, offsetDate })) this.request.offsetId = message.id + 1;
            }
        } else {
            this.request = historyRequest(this.entity, offsets);
        }

        if (this.limit <= 0) {
            this.total = totalOf(await client.invoke(this.request));
            return false;
        }
        if (!this.waitTime) this.waitTime = this.limit > MESSAGES_WITHOUT_PAUSE ? MESSAGES_PAUSE_S : 0;
        this.addOffset = addOffset;
        this.maxId = reverse ? maxId || Number.MAX_SAFE_INTEGER : maxId;
        this.minId = minId;
        this.lastId = reverse ? 0 : Number.MAX_SAFE_INTEGER;
        this.received = 0;
    }

    async _loadNextChunk() {
        const { request, reverse } = this;
        if (!request) throw new Error("Request not set yet");
        request.limit = Math.min(this.left, MAX_CHUNK_SIZE);
        if (reverse && !(request instanceof Api.messages.SearchGlobal)) request.addOffset = this.addOffset! - request.limit;
        const page = await this.client.invoke(request);
        if (page instanceof Api.messages.MessagesNotModified) return true;
        this.total = totalOf(page);

        const entities = collectEntities(page.users, page.chats);
        for (const message of reverse ? page.messages.reverse() : page.messages) {
            if (!this._messageInRange(message as Api.Message)) return true;
            this.lastId = message.id;
            this.buffer?.push(finishMessage(this.client, message, entities, this.entity));
        }
        if (this.isLastPage(page) || !this.buffer) return true;
        this._updateOffset(this.buffer[this.buffer.length - 1], page);
    }

    private isLastPage(page: Exclude<Api.messages.TypeMessages, Api.messages.MessagesNotModified>): boolean {
        const { length } = page.messages;
        this.received += length;
        if (length >= this.request!.limit) return false;
        if (!length || !("count" in page) || this.request instanceof Api.messages.SearchGlobal) return true;
        return this.received >= page.count;
    }

    _messageInRange(message: Api.Message) {
        if (!this.entity) return true;
        const { id } = message;
        const isOutside = this.reverse ? id <= this.lastId! || id >= this.maxId! : id >= this.lastId! || id <= this.minId!;
        return !isOutside;
    }

    [Symbol.asyncIterator](): AsyncIterator<Api.Message, any, undefined> {
        return super[Symbol.asyncIterator]();
    }

    _updateOffset(lastMessage: Api.Message, response: any) {
        const { request } = this;
        if (!request) throw new Error("Request not set yet");
        request.offsetId = this.reverse ? lastMessage.id + 1 : lastMessage.id;
        if (request instanceof Api.messages.SearchGlobal) {
            request.offsetPeer = lastMessage.inputChat || new Api.InputPeerEmpty();
            request.offsetRate = response.nextRate;
        } else if (request instanceof Api.messages.Search) {
            request.maxDate = -1;
        } else {
            request.offsetDate = lastMessage.date;
        }
    }
}
