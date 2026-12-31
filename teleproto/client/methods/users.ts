import { Api } from "../../tl";
import type { Entity, EntityLike } from "../../define";
import { _entityType, _EntityType, isArrayLike, returnBigInt, TotalList, unionId } from "../../Helpers";
import * as utils from "../../Utils";
import type { TelegramClient } from "../TelegramClient";
import { rememberSelf } from "../rememberSelf";
import bigInt = require("big-integer");

export { invoke } from "../rpc/invoke";

/**
 * Returns the current user as an {@link Api.User}, or as an {@link Api.InputPeerUser}
 * if `inputPeer` is `true` (useful when only the input peer is needed without a full API call).
 *
 * The result is cached after the first call.
 * @hidden
 */
export async function getMe<
    T extends boolean,
    R = T extends true ? Api.InputPeerUser : Api.User
>(client: TelegramClient, inputPeer: T): Promise<R> {
    if (inputPeer && client._selfInputPeer) {
        return client._selfInputPeer as unknown as R;
    }
    const me = (
        await client.api.users.getUsers({ id: [new Api.InputUserSelf()] })
    )[0] as Api.User;
    rememberSelf(client, me);
    return inputPeer
        ? (client._selfInputPeer as unknown as R)
        : (me as unknown as R);
}

/** @hidden */
export async function isBot(client: TelegramClient) {
    if (client._bot === undefined) {
        const me = await client.getMe();
        if (me) {
            return !(me instanceof Api.InputPeerUser) ? me.bot : undefined;
        }
    }
    return client._bot;
}

/** @hidden */
export async function isUserAuthorized(client: TelegramClient) {
    try {
        await client.api.updates.getState();
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Resolves one or more entity-like values into their full {@link Entity} objects
 * by calling the appropriate Telegram API methods (`users.GetUsers`, `messages.GetChats`,
 * `channels.GetChannels`).
 *
 * @param client - The Telegram client instance.
 * @param entity - A single entity or array of entities to resolve (usernames, IDs, peers, etc.).
 * @returns A single entity if a single value was given, or an array of entities.
 * @hidden
 */
export async function getEntity(
    client: TelegramClient,
    entity: EntityLike | EntityLike[]
): Promise<Entity | Entity[]> {
    const isList = isArrayLike<EntityLike>(entity);
    const inputs: (Api.TypeInputPeer | string)[] = [];
    for (const item of isList ? entity : [entity]) inputs.push(await inputPeerOrName(client, item));
    const known = await fetchEntities(client, inputs);
    const result: Entity[] = [];
    for (const input of inputs) {
        if (typeof input === "string") {
            result.push((await _getEntityFromString(client, input)) as Entity);
        } else if (input instanceof Api.InputPeerSelf) {
            const self = [...known.values()].find((found) => found instanceof Api.User && found.self);
            if (self) result.push(self);
        } else {
            result.push(known.get(utils.getPeerId(input))!);
        }
    }
    return isList ? result : result[0];
}

function inputPeerOrName(client: TelegramClient, entity: EntityLike): Promise<Api.TypeInputPeer> | string {
    if (typeof entity !== "string") return client.getInputEntity(entity);
    const id = utils.parseID(entity);
    return id ? client.getInputEntity(id) : entity;
}

function typeOf(input: Api.TypeInputPeer | string): number | undefined {
    try {
        return _entityType(input);
    } catch {
        return undefined;
    }
}

async function fetchEntities(client: TelegramClient, inputs: (Api.TypeInputPeer | string)[]): Promise<Map<string, Entity>> {
    const ofType = (type: number) => inputs.filter((input) => typeOf(input) === type);
    const users = ofType(_EntityType.USER) as unknown as Api.TypeInputUser[];
    const chats = ofType(_EntityType.CHAT) as Api.InputPeerChat[];
    const channels = ofType(_EntityType.CHANNEL) as unknown as Api.TypeInputChannel[];
    const foundUsers = users.length ? await client.api.users.getUsers({ id: users }) : [];
    const foundChats = chats.length ? (await client.api.messages.getChats({ id: chats.map(({ chatId }) => chatId) })).chats : [];
    const foundChannels = channels.length ? await fetchChannels(client, channels) : [];
    return new Map([...foundUsers, ...foundChannels, ...foundChats].map((found) => [utils.getPeerId(found), found]));
}

async function fetchChannels(client: TelegramClient, inputs: Api.TypeInputChannel[]): Promise<Api.TypeChat[]> {
    try {
        return (await client.api.channels.getChannels({ id: inputs })).chats;
    } catch (e: any) {
        if (e?.errorMessage !== "COMMUNITY_ID_INVALID") throw e;
    }
    const joined = await client.api.communities.getJoinedCommunities();
    const communities = new Map(joined.chats.map((chat) => [chat.id.toString(), chat]));
    const found: Api.TypeChat[] = [];
    const rest: Api.TypeInputChannel[] = [];
    for (const input of inputs) {
        const { channelId } = input as Api.InputChannel;
        const community = channelId && communities.get(channelId.toString());
        if (community) found.push(community);
        else rest.push(input);
    }
    if (!rest.length) return found;
    const { chats } = await client.api.channels.getChannels({ id: rest });
    return [...found, ...chats];
}

function isId(peer: EntityLike): boolean {
    if (typeof peer === "string") return !!utils.parseID(peer);
    return typeof peer === "number" || typeof peer === "bigint" || bigInt.isInstance(peer);
}

function findKnown({ _entityCache: cache }: TelegramClient, peer: EntityLike): Api.TypeInputPeer | undefined {
    if (isId(peer)) {
        const id = peer.toString();
        return cache.has(id) ? cache.get(id) : undefined;
    }
    if (typeof peer !== "object") return undefined;
    if ((peer as Api.TypePeer | null)?.SUBCLASS_OF_ID === unionId("Peer")) {
        return cache.getMarked(utils.getPeerId(peer)) ?? utils.findInputPeer(peer);
    }
    try {
        return utils.getInputPeer(peer);
    } catch {
        return undefined;
    }
}

/**
 * Resolves an entity-like value into an {@link Api.TypeInputPeer}, using (in order):
 * 1. Direct InputPeer conversion
 * 2. In-memory entity cache
 * 3. Known strings ("me", "this", "self")
 * 4. Session (disk) cache
 * 5. Network lookup (username resolution, `users.GetUsers`, `channels.GetChannels`)
 *
 * @param client - The Telegram client instance.
 * @param peer - The entity to resolve (username, phone, ID, Peer object, etc.).
 * @returns The corresponding InputPeer.
 * @throws {Error} If the entity cannot be resolved by any means.
 * @hidden
 */
export async function getInputEntity(
    client: TelegramClient,
    peer: EntityLike
): Promise<Api.TypeInputPeer> {
    const known = findKnown(client, peer);
    if (known) return known;
    if (typeof peer === "string" && ["me", "this", "self"].includes(peer)) return new Api.InputPeerSelf();
    try {
        if (peer != undefined) return await client.session.getInputEntity(peer);
    } catch {}
    if (typeof peer === "string") return utils.getInputPeer(await _getEntityFromString(client, peer));
    const wanted = utils.getPeer(typeof peer === "number" ? returnBigInt(peer) : peer);
    const found = await fetchInputPeer(client, wanted);
    if (found) return found;
    throw new Error(
        `Could not find the input entity for ${JSON.stringify(wanted)}.
         Please read https://docs.teleproto.dev/concepts/entities to find out more details.`
    );
}

async function fetchInputPeer(client: TelegramClient, peer: Api.TypePeer): Promise<Api.TypeInputPeer | undefined> {
    if (peer instanceof Api.PeerChat) return new Api.InputPeerChat({ chatId: peer.chatId });
    if (peer instanceof Api.PeerUser) return fetchInputUser(client, peer);
    return peer instanceof Api.PeerChannel ? fetchInputChannel(client, peer) : undefined;
}

async function fetchSeenUser(client: TelegramClient, userId: bigInt.BigInteger): Promise<Api.TypeInputPeer | undefined> {
    const seen = client._entityCache.getSeen(userId);
    if (!seen || (await isBot(client))) return undefined;
    const { messageId, channel } = seen;
    if (channel) return new Api.InputPeerUserFromMessage({ peer: channel, msgId: messageId, userId });
    await client.api.messages.getMessages({ id: [new Api.InputMessageID({ id: messageId })] });
    return client._entityCache.getMarked(userId.toString());
}

async function fetchInputUser(client: TelegramClient, { userId }: Api.PeerUser): Promise<Api.TypeInputPeer | undefined> {
    const seen = await fetchSeenUser(client, userId);
    if (seen) return seen;
    const [user] = await client.api.users.getUsers({ id: [new Api.InputUser({ userId, accessHash: bigInt.zero })] });
    return user && !(user instanceof Api.UserEmpty) ? utils.getInputPeer(user) : undefined;
}

async function fetchInputChannel(client: TelegramClient, { channelId }: Api.PeerChannel): Promise<Api.TypeInputPeer | undefined> {
    try {
        const [channel] = await fetchChannels(client, [new Api.InputChannel({ channelId, accessHash: bigInt.zero })]);
        return utils.getInputPeer(channel);
    } catch (e) {
        client._log.error("Error while resolving channel entity", e);
        if (client._errorHandler) await client._errorHandler(e as Error);
        return undefined;
    }
}

/** @hidden */
export async function _getEntityFromString(
    client: TelegramClient,
    string: string
): Promise<Api.TypeUser | Api.TypeInputPeer | Api.TypeChat> {
    const phone = utils.parsePhone(string);
    const contact = phone && (await findContact(client, phone));
    if (contact) return contact;
    const id = utils.parseID(string);
    if (id) return getInputEntity(client, id);
    if (["me", "this"].includes(string.toLowerCase())) return client.getMe();
    const { username, isInvite } = utils.parseUsername(string);
    const found = isInvite ? await chatOfInvite(client, username) : username && (await findByUsername(client, username));
    if (found) return found;
    throw new Error(`Cannot find any entity corresponding to "${string}"`);
}

async function findContact(client: TelegramClient, phone: string): Promise<Api.TypeUser | undefined> {
    try {
        const result = await client.api.contacts.getContacts({ hash: bigInt.zero });
        if (result instanceof Api.contacts.ContactsNotModified) return undefined;
        return result.users.find((user) => user instanceof Api.User && user.phone === phone);
    } catch (e: any) {
        if (e.errorMessage !== "BOT_METHOD_INVALID") throw e;
        throw new Error("Cannot get entity by phone number as a bot (try using integer IDs, not strings)");
    }
}

async function chatOfInvite(client: TelegramClient, hash: string): Promise<Api.TypeChat | undefined> {
    const invite = await client.api.messages.checkChatInvite({ hash });
    if (invite instanceof Api.ChatInvite) {
        throw new Error("Cannot get entity from a channel (or group) that you are not part of. Join the group and retry");
    }
    return invite instanceof Api.ChatInviteAlready ? invite.chat : undefined;
}

async function findByUsername(client: TelegramClient, username: string): Promise<Api.TypeUser | Api.TypeChat | undefined> {
    try {
        const { peer, users, chats } = await client.api.contacts.resolveUsername({ username });
        const id = returnBigInt(utils.getPeerId(peer, false));
        const candidates: (Api.TypeUser | Api.TypeChat)[] = peer instanceof Api.PeerUser ? users : chats;
        return candidates.find((candidate) => returnBigInt(candidate.id).equals(id));
    } catch (e: any) {
        if (e.errorMessage !== "USERNAME_NOT_OCCUPIED") throw e;
        throw new Error(`No user has "${username}" as username`);
    }
}

/** @hidden */
export async function getPeerId(
    client: TelegramClient,
    peer: EntityLike,
    addMark = true
) {
    if (isId(peer)) return utils.getPeerId(peer, addMark);
    const entity = (typeof peer === "string" ? await client.getInputEntity(peer) : peer) as Api.TypeInputPeer;
    const isPeer = entity.SUBCLASS_OF_ID === unionId("Peer") || entity.SUBCLASS_OF_ID === unionId("InputPeer");
    const input = isPeer ? await client.getInputEntity(entity) : entity;
    return utils.getPeerId(input instanceof Api.InputPeerSelf ? await client.getMe(true) : input, addMark);
}

/** @hidden */
export async function _getPeer(client: TelegramClient, peer: EntityLike) {
    if (!peer) {
        return undefined;
    }
    const [i, cls] = utils.resolveId(
        returnBigInt(await client.getPeerId(peer))
    );
    return new cls({
        userId: i,
        channelId: i,
        chatId: i,
    });
}

async function inputChannelOf(client: TelegramClient, entity: EntityLike): Promise<Api.TypeInputChannel> {
    return utils.getInputChannel(await client.getInputEntity(entity));
}

/** @hidden */
export async function _getInputDialog(client: TelegramClient, dialog: any): Promise<any> {
    if (dialog?.inputDialog) return _getInputDialog(client, dialog.inputDialog);
    if (dialog instanceof Api.InputDialogPeerCommunity) {
        dialog.community = await inputChannelOf(client, dialog.community);
        return dialog;
    }
    if (dialog instanceof Api.InputDialogPeerFolder) return dialog;
    if (dialog instanceof Api.Community || dialog instanceof Api.CommunityForbidden) return utils.getInputDialog(dialog);
    if (dialog instanceof Api.DialogCommunity || dialog instanceof Api.DialogPeerCommunity) {
        const community = new Api.PeerChannel({ channelId: dialog.communityId });
        return new Api.InputDialogPeerCommunity({ community: await inputChannelOf(client, community) });
    }
    if (dialog?.SUBCLASS_OF_ID === unionId("InputPeer")) return new Api.InputDialogPeer({ peer: dialog });
    if (dialog?.SUBCLASS_OF_ID === unionId("InputDialogPeer")) {
        dialog.peer = await client.getInputEntity(dialog.peer);
        return dialog;
    }
    return new Api.InputDialogPeer({ peer: await client.getInputEntity(dialog) });
}

/** @hidden */
export async function _getInputNotify(client: TelegramClient, notify: any): Promise<any> {
    if (notify instanceof Api.Community || notify instanceof Api.CommunityForbidden) {
        return new Api.InputNotifyCommunity({ community: await inputChannelOf(client, notify) });
    }
    if (notify instanceof Api.InputNotifyCommunity) {
        notify.community = await inputChannelOf(client, notify.community);
        return notify;
    }
    if (notify instanceof Api.NotifyCommunity || notify instanceof Api.DialogCommunity) {
        const community = new Api.PeerChannel({ channelId: notify.communityId });
        return new Api.InputNotifyCommunity({ community: await inputChannelOf(client, community) });
    }
    if (notify?.SUBCLASS_OF_ID === unionId("InputNotifyPeer")) {
        if (notify instanceof Api.InputNotifyPeer) notify.peer = await client.getInputEntity(notify.peer);
        return notify;
    }
    return new Api.InputNotifyPeer({ peer: await client.getInputEntity(notify) });
}

/** @hidden */
export function _selfId(client: TelegramClient) {
    return client._selfInputPeer ? client._selfInputPeer.userId : undefined;
}

/** Parameters for {@link TelegramClient.getCommonChats}. */
export interface GetCommonChatsParams {
    /** Maximum chat ID to return (for pagination). */
    maxId?: bigInt.BigInteger;
    /** Maximum number of chats to return. */
    limit?: number;
}

/** @hidden */
export async function getCommonChats(
    client: TelegramClient,
    entity: EntityLike,
    params: GetCommonChatsParams = {}
): Promise<TotalList<Api.TypeChat>> {
    const user = await client.getInputEntity(entity);
    const result = await client.invoke(
        new Api.messages.GetCommonChats({
            userId: user as unknown as Api.TypeInputUser,
            maxId: params.maxId ?? bigInt.zero,
            limit: params.limit ?? 100,
        })
    );
    const chats = new TotalList<Api.TypeChat>();
    chats.push(...result.chats);
    chats.total =
        result instanceof Api.messages.ChatsSlice
            ? result.count
            : result.chats.length;
    return chats;
}
