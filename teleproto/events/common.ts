import { Api } from "../tl";
import type { Entity, EntityLike } from "../define";
import { ChatGetter } from "../tl/custom";
import type { TelegramClient } from "../client/TelegramClient";
import { lookUpChat } from "../client/updates/delivery/lookUpChat";

import { isArrayLike, returnBigInt, unionId } from "../Helpers";
import { _getEntityPair, getPeerId, parseID } from "../Utils";
import { SenderGetter } from "../tl/custom/senderGetter";
import bigInt = require("big-integer");

function plainIdOf(chat: EntityLike): bigInt.BigInteger | undefined {
    if (typeof chat === "string") return parseID(chat);
    const isNumber = typeof chat === "number" || typeof chat === "bigint" || bigInt.isInstance(chat);
    return isNumber ? returnBigInt(chat) : undefined;
}

function knownIdsOf(chat: EntityLike): string[] | undefined {
    const id = plainIdOf(chat);
    if (id?.isNegative()) return [getPeerId(id)];
    if (id) {
        const candidates = [new Api.PeerUser({ userId: id }), new Api.PeerChat({ chatId: id }), new Api.PeerChannel({ channelId: id })];
        return candidates.map((peer) => getPeerId(peer));
    }
    const isPeer = typeof chat === "object" && (chat as Api.TypePeer).SUBCLASS_OF_ID === unionId("Peer");
    return isPeer ? [getPeerId(chat)] : undefined;
}

async function askForId(client: TelegramClient, chat: EntityLike): Promise<string> {
    const peer = typeof chat === "string" ? await lookUpChat(client, chat) : await client.getInputEntity(chat);
    return getPeerId(peer instanceof Api.InputPeerSelf ? await client.getMe(true) : peer);
}

/** @hidden */
export async function _intoIdSet(
    client: TelegramClient,
    chats: EntityLike[] | EntityLike | undefined
): Promise<string[] | undefined> {
    if (chats == undefined) return undefined;
    const list = isArrayLike<EntityLike>(chats) ? chats : [chats];
    const ids = new Set<string>();
    for (const chat of list) {
        const found = knownIdsOf(chat) ?? [await askForId(client, chat)];
        found.forEach((id) => ids.add(id));
    }
    return [...ids];
}

interface ChatFields {
    peer?: Api.TypePeer;
    channelId?: bigInt.BigInteger;
    chatId?: bigInt.BigInteger;
    userId?: bigInt.BigInteger;
}

/** @hidden */
export function chatPeerOf(update: object): Api.TypePeer | undefined {
    const { peer, channelId, chatId, userId } = update as ChatFields;
    if (peer) return peer;
    if (channelId) return new Api.PeerChannel({ channelId });
    if (chatId) return new Api.PeerChat({ chatId });
    return userId && new Api.PeerUser({ userId });
}

/** @hidden */
export async function fetchUser(client: TelegramClient | undefined, userId: bigInt.BigInteger): Promise<Api.User | undefined> {
    try {
        const entity = await client?.getEntity(new Api.PeerUser({ userId }));
        return entity instanceof Api.User ? entity : undefined;
    } catch {
        return undefined;
    }
}

/** @hidden */
export async function fetchMessages({ client, chatId }: EventCommon, ids: number[]): Promise<Api.Message[] | undefined> {
    if (!client || !chatId || !ids.length) return undefined;
    try {
        return await client.getMessages(chatId, { ids });
    } catch {
        return undefined;
    }
}

/** @hidden */
export function finishMessage(message: Api.Message, client: TelegramClient, update: { _entities?: Map<unknown, Entity> }) {
    try {
        message._finishInit(client, update._entities || new Map());
    } catch (error) {
        client._log.error("Got error while trying to finish init message with id " + message.id, error);
        const reporting = async () => client._errorHandler?.(error as Error);
        reporting().catch((failure) => client._log.error(`Error in update error handler: ${failure}`));
    }
}

export interface DefaultEventInterface {
    /**
     * May be one or more entities (username/peer/etc.), preferably IDs.
     * By default, only matching chats will be handled.
     */
    chats?: EntityLike[];
    /**
     * Whether to treat the chats as a blacklist instead of as a whitelist (default).
     * With `true`, every chat will be handled *except* those specified in `chats`.
     */
    blacklistChats?: boolean;
    /**
     * A custom filter: it gets the event and returns whether to handle it. Any truthy value will do.
     */
    func?: CallableFunction;
}

/**
 * The common event builder, with builtin support to filter per chat.
 * All events inherit this.
 */
export class EventBuilder {
    chats?: string[];
    blacklistChats: boolean;
    resolved: boolean;
    func?: CallableFunction;
    client?: TelegramClient;

    constructor(eventParams: DefaultEventInterface) {
        this.chats = eventParams.chats?.map((x) =>
            typeof x == "object" && "SUBCLASS_OF_ID" in x ? (x as unknown as string) : x.toString()
        );
        this.blacklistChats = eventParams.blacklistChats || false;
        this.resolved = false;
        this.func = eventParams.func;
    }

    build(
        update: Api.TypeUpdate,
        callback?: CallableFunction,
        selfId?: bigInt.BigInteger
    ): any {
        if (update) return update;
    }

    async resolve(client: TelegramClient) {
        if (this.resolved) return;
        await this._resolve(client);
        this.resolved = true;
    }

    async _resolve(client: TelegramClient) {
        this.chats = await _intoIdSet(client, this.chats);
    }

    filter(
        event: EventCommon | EventCommonSender
    ): undefined | EventCommon | EventCommonSender {
        if (!this.resolved) return;
        if (this.chats != undefined) {
            if (event.chatId == undefined) return;
            const inside = this.chats.includes(event.chatId.toString());
            if (inside == this.blacklistChats) return;
        }
        if (this.func && !this.func(event)) return;
        return event;
    }
}

function attachChat(event: EventCommon | EventCommonSender, client: TelegramClient) {
    event._client = client;
    const { chatId } = event;
    if (chatId) [event._chat, event._inputChat] = _getEntityPair(chatId.toString(), event._entities, client._entityCache);
}

interface EventCommonInterface {
    chatPeer?: EntityLike;
    msgId?: number;
    broadcast?: boolean;
}

export class EventCommon extends ChatGetter {
    _eventName = "Event";
    _entities: Map<string, Entity>;
    _messageId?: number;

    constructor({ chatPeer, msgId, broadcast }: EventCommonInterface) {
        super();
        ChatGetter.initChatClass(this, { chatPeer, broadcast });
        this._entities = new Map();
        this._client = undefined;
        this._messageId = msgId;
    }

    _setClient(client: TelegramClient) {
        attachChat(this, client);
    }

    get client() {
        return this._client;
    }
}

export class EventCommonSender extends SenderGetter {
    _eventName = "Event";
    _entities: Map<string, Entity>;
    _messageId?: number;

    constructor({ chatPeer, msgId, broadcast }: EventCommonInterface) {
        super();
        SenderGetter.initChatClass(this, { chatPeer, broadcast });
        this._entities = new Map();
        this._client = undefined;
        this._messageId = msgId;
    }

    _setClient(client: TelegramClient) {
        attachChat(this, client);
        const { senderId } = this;
        if (senderId) [this._sender, this._inputSender] = _getEntityPair(senderId.toString(), this._entities, client._entityCache);
    }

    get client() {
        return this._client;
    }
}
