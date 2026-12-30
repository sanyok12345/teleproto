import type { TelegramClient } from "../TelegramClient";
import type {
    EntitiesLike,
    Entity,
    EntityLike,
    FileLike,
} from "../../define";
import { _uploadPhoto } from "./uploads";
import { _parseInviteHash } from "./inviteLinks";
import { collectEntities, type EntityMap } from "../updates/updateKinds";
import {
    sleep,
    getMinBigInt,
    TotalList,
    returnBigInt,
} from "../../Helpers";
import { RequestIter } from "../../requestIter";
import * as helpers from "../../Helpers";
import * as utils from "../../Utils";
import { Api } from "../../tl";
import bigInt = require("big-integer");
import type { BigInteger } from "big-integer";
import { getPeerId } from "../../Utils";

const MAX_PARTICIPANTS_CHUNK_SIZE = 200;
const MAX_ADMIN_LOG_CHUNK_SIZE = 100;
const KICK_PAUSE_MS = 500;

export type UserWithParticipant = Api.User & {
    participant?: Api.TypeChannelParticipant | Api.TypeChatParticipant;
};

const CHAT_ACTIONS = {
    typing: () => new Api.SendMessageTypingAction(),
    contact: () => new Api.SendMessageChooseContactAction(),
    game: () => new Api.SendMessageGamePlayAction(),
    location: () => new Api.SendMessageGeoLocationAction(),

    "record-audio": () => new Api.SendMessageRecordAudioAction(),
    "record-voice": () => new Api.SendMessageRecordAudioAction(),
    "record-round": () => new Api.SendMessageRecordRoundAction(),
    "record-video": () => new Api.SendMessageRecordVideoAction(),

    audio: () => new Api.SendMessageUploadAudioAction({ progress: 1 }),
    voice: () => new Api.SendMessageUploadAudioAction({ progress: 1 }),
    song: () => new Api.SendMessageUploadAudioAction({ progress: 1 }),
    round: () => new Api.SendMessageUploadRoundAction({ progress: 1 }),
    video: () => new Api.SendMessageUploadVideoAction({ progress: 1 }),

    photo: () => new Api.SendMessageUploadPhotoAction({ progress: 1 }),
    document: () => new Api.SendMessageUploadDocumentAction({ progress: 1 }),
    file: () => new Api.SendMessageUploadDocumentAction({ progress: 1 }),

    cancel: () => new Api.SendMessageCancelAction(),
};

type ParticipantsFilterClass = new (args?: { q: string }) => Api.TypeChannelParticipantsFilter;

interface ParticipantsIterInterface {
    entity: EntityLike;
    filter?: Api.TypeChannelParticipantsFilter | ParticipantsFilterClass;
    offset?: number;
    search?: string;
    showTotal?: boolean;
}

function toFilter(filter: ParticipantsIterInterface["filter"]): Api.TypeChannelParticipantsFilter | undefined {
    if (typeof filter !== "function") return filter;
    const withQuery: unknown[] = [
        Api.ChannelParticipantsBanned, Api.ChannelParticipantsKicked, Api.ChannelParticipantsSearch, Api.ChannelParticipantsContacts,
    ];
    return new filter(withQuery.includes(filter) ? { q: "" } : undefined);
}

function isNamed(entity: Entity, query: string): boolean {
    const username = "username" in entity ? entity.username || "" : "";
    return [utils.getDisplayName(entity), username].some((name) => name.toLowerCase().includes(query));
}

function userIdOf(participant: Api.TypeChatParticipant | Api.TypeChannelParticipant): BigInteger | undefined {
    if ("userId" in participant) return participant.userId;
    return participant.peer instanceof Api.PeerUser ? participant.peer.userId : undefined;
}

export class _ParticipantsIter extends RequestIter {
    private query?: string;
    private request?: Api.channels.GetParticipants;

    async _init({
        entity,
        filter,
        offset,
        search,
        showTotal,
    }: ParticipantsIterInterface): Promise<boolean | void> {
        const channelFilter = toFilter(filter);
        const peer = await this.client.getInputEntity(entity);
        const isChannel = helpers._entityType(peer) === helpers._EntityType.CHANNEL;
        this.query = search && (channelFilter || !isChannel) ? search.toLowerCase() : undefined;
        this.request = undefined;
        if (peer instanceof Api.InputPeerChat) return this.readChat(peer);
        if (!isChannel) return this.readUser(peer);
        if (showTotal) {
            const { fullChat } = await this.client.api.channels.getFullChannel({ channel: utils.getInputChannel(peer) });
            if (fullChat instanceof Api.ChannelFull) this.total = fullChat.participantsCount;
        }
        this.request = new Api.channels.GetParticipants({
            channel: peer,
            filter: channelFilter || new Api.ChannelParticipantsSearch({ q: search || "" }),
            offset: offset || 0,
            limit: MAX_PARTICIPANTS_CHUNK_SIZE,
            hash: bigInt.zero,
        });
    }

    async _loadNextChunk(): Promise<boolean | undefined> {
        while (this.request) {
            const { request } = this;
            request.limit = Math.min(this.left, MAX_PARTICIPANTS_CHUNK_SIZE);
            const page = await this.client.invoke(request);
            if (page instanceof Api.channels.ChannelParticipantsNotModified || !page.participants.length) {
                this.request = undefined;
                return true;
            }
            request.offset += page.participants.length;
            this.addMembers(page.participants, page.users);
            if (this.buffer?.length) return undefined;
        }
        return true;
    }

    [Symbol.asyncIterator](): AsyncIterator<UserWithParticipant, any, undefined> {
        return super[Symbol.asyncIterator]();
    }

    private async readChat({ chatId }: Api.InputPeerChat): Promise<boolean | undefined> {
        const { fullChat, users } = await this.client.api.messages.getFullChat({ chatId });
        if (!(fullChat instanceof Api.ChatFull)) return undefined;
        if (fullChat.participants instanceof Api.ChatParticipantsForbidden) {
            this.total = 0;
            return false;
        }
        const { participants } = fullChat.participants;
        this.total = participants.length;
        this.addMembers(participants, users);
        return true;
    }

    private async readUser(peer: Api.TypeInputPeer): Promise<boolean> {
        this.total = 1;
        if (this.limit !== 0) this.addMember((await this.client.getEntity(peer)) as UserWithParticipant);
        return true;
    }

    private addMembers(participants: (Api.TypeChatParticipant | Api.TypeChannelParticipant)[], users: Api.TypeUser[]) {
        const known = new Map(users.map((user) => [user.id.toString(), user]));
        for (const participant of participants) {
            const userId = userIdOf(participant);
            const user = userId && known.get(userId.toString());
            if (user) this.addMember(user as UserWithParticipant, participant);
        }
    }

    private addMember(user: UserWithParticipant, participant?: UserWithParticipant["participant"]) {
        if (this.query && !isNamed(user, this.query)) return;
        user.participant = participant;
        this.buffer?.push(user);
    }
}

/** Event filter for {@link TelegramClient.iterAdminLog}/{@link TelegramClient.getAdminLog}. Set only the event types you want. */
export interface AdminLogFilterParams {
    /** Join events, including joins via invite links. */
    join?: boolean;
    /** Leave events. */
    leave?: boolean;
    /** Invite events. */
    invite?: boolean;
    /** Ban events. */
    ban?: boolean;
    /** Unban events. */
    unban?: boolean;
    /** Kick events. */
    kick?: boolean;
    /** Unkick events. */
    unkick?: boolean;
    /** Admin promotion events. */
    promote?: boolean;
    /** Admin demotion events. */
    demote?: boolean;
    /** Info changes (title, about, photo…). */
    info?: boolean;
    /** Settings changes. */
    settings?: boolean;
    /** Message pin events. */
    pinned?: boolean;
    /** Message edit events. */
    edit?: boolean;
    /** Message delete events. */
    delete?: boolean;
    /** Group call events. */
    groupCall?: boolean;
    /** Invite link create/edit/revoke/delete events. */
    invites?: boolean;
    /** Message send events. */
    send?: boolean;
    /** Forum topic events. */
    forums?: boolean;
    /** Channel subscription extension events. */
    subExtend?: boolean;
    /** Admin custom-rank change events. */
    editRank?: boolean;
}

/** Parameters for {@link TelegramClient.iterAdminLog}/{@link TelegramClient.getAdminLog}. */
export interface AdminLogParams extends AdminLogFilterParams {
    /** How many events to retrieve. Defaults to all. */
    limit?: number;
    /** Search query to filter events. */
    search?: string;
    /** Only show events from these admins. */
    admins?: EntitiesLike;
    /** Minimum event ID. */
    minId?: BigInteger;
    /** Maximum event ID. */
    maxId?: BigInteger;
}

export class _AdminLogIter extends RequestIter {
    private entity?: Api.TypeInputPeer;
    private request?: Api.channels.GetAdminLog;

    async _init(params: { entity: EntityLike } & AdminLogParams) {
        const { entity, search, admins, minId, maxId, limit, ...events } = params;
        this.entity = await this.client.getInputEntity(entity);
        const adminPeers: Api.TypeInputPeer[] = [];
        for (const admin of admins || []) adminPeers.push(await this.client.getInputEntity(admin));
        this.request = new Api.channels.GetAdminLog({
            channel: this.entity,
            q: search || "",
            minId: minId ?? bigInt.zero,
            maxId: maxId ?? bigInt.zero,
            limit: 0,
            eventsFilter: Object.values(events).includes(true) ? new Api.ChannelAdminLogEventsFilter(events) : undefined,
            admins: admins ? adminPeers : undefined,
        });
    }

    async _loadNextChunk() {
        const { client, request } = this;
        if (!request) return true;
        request.limit = Math.min(this.left, MAX_ADMIN_LOG_CHUNK_SIZE);
        const { events, users, chats } = await client.invoke(request);
        if (!events.length) return true;
        request.maxId = getMinBigInt(events.map(({ id }) => id));
        const entities = collectEntities(users, chats);
        for (const event of events) {
            if (event.action instanceof Api.ChannelAdminLogEventActionEditMessage) this.finishEdit(event.action, entities);
            this.buffer?.push(event);
        }
        if (events.length < request.limit) return true;
    }

    private finishEdit({ prevMessage, newMessage }: Api.ChannelAdminLogEventActionEditMessage, entities: EntityMap) {
        try {
            for (const message of [prevMessage, newMessage] as Api.Message[]) message._finishInit(this.client, entities, this.entity);
        } catch {}
    }

    [Symbol.asyncIterator](): AsyncIterator<
        Api.ChannelAdminLogEvent,
        any,
        undefined
    > {
        return super[Symbol.asyncIterator]();
    }
}

/** Parameters for {@link TelegramClient.iterParticipants} and {@link TelegramClient.getParticipants}. */
export interface IterParticipantsParams {
    /** How many members to retrieve. Defaults to everyone. */
    limit?: number;
    /** How many members to skip. Defaults to 0. */
    offset?: number;
    /** A query string to filter participants based on their display names and usernames. Defaults to `""` (everyone). */
    search?: string;
    /** Optional filter to be used, e.g. only admins or only banned members. Some filters need more permissions. */
    filter?: Api.TypeChannelParticipantsFilter;
    /** Whether to send an extra request (`channels.getFullChannel`) for the total number of members of a channel. Without it `total` is not set. */
    showTotal?: boolean;
}

/** @hidden */
export function iterParticipants(
    client: TelegramClient,
    entity: EntityLike,
    { limit, offset, search, filter, showTotal = true }: IterParticipantsParams
) {
    return new _ParticipantsIter(
        client,
        limit ?? Number.MAX_SAFE_INTEGER,
        {},
        {
            entity: entity,
            filter: filter,
            offset: offset ?? 0,
            search: search,
            showTotal: showTotal,
        }
    );
}

/** @hidden */
export async function getParticipants(
    client: TelegramClient,
    entity: EntityLike,
    params: IterParticipantsParams
) {
    const it = client.iterParticipants(entity, params);
    return (await it.collect()) as TotalList<UserWithParticipant>;
}

/** @hidden */
export async function kickParticipant(
    client: TelegramClient,
    entity: EntityLike,
    participant: EntityLike
) {
    const peer = await client.getInputEntity(entity);
    const user = await client.getInputEntity(participant);
    const type = helpers._entityType(peer);
    if (type === helpers._EntityType.CHAT) {
        const request = new Api.messages.DeleteChatUser({
            chatId: returnBigInt(getPeerId(entity)),
            userId: returnBigInt(getPeerId(participant)),
        });
        return client._getResponseMessage(request, await client.invoke(request), entity);
    }
    if (type !== helpers._EntityType.CHANNEL) throw new Error("You must pass either a channel or a chat");
    if (user instanceof Api.InputPeerSelf) {
        const request = new Api.channels.LeaveChannel({ channel: peer });
        return client._getResponseMessage(request, await client.invoke(request), entity);
    }
    const ban = new Api.channels.EditBanned({
        channel: peer,
        participant: user,
        bannedRights: new Api.ChatBannedRights({ untilDate: 0, viewMessages: true }),
    });
    const result = await client.invoke(ban);
    await sleep(KICK_PAUSE_MS);
    await client.invoke(
        new Api.channels.EditBanned({
            channel: peer,
            participant: user,
            bannedRights: new Api.ChatBannedRights({ untilDate: 0 }),
        })
    );
    return client._getResponseMessage(ban, result, entity);
}

// region admin rights

/** Restrictions to apply with {@link TelegramClient.editBanned}. Every unset right stays allowed. */
export interface EditBannedParams {
    /** Until when the restrictions apply. Defaults to forever. */
    untilDate?: number | Date;
    /** Disallow viewing messages (a full ban — kicks the participant). */
    viewMessages?: boolean;
    /** Disallow sending messages of any kind. */
    sendMessages?: boolean;
    /** Disallow sending any media. */
    sendMedia?: boolean;
    /** Disallow sending stickers. */
    sendStickers?: boolean;
    /** Disallow sending GIFs. */
    sendGifs?: boolean;
    /** Disallow sending games. */
    sendGames?: boolean;
    /** Disallow using inline bots. */
    sendInline?: boolean;
    /** Disallow embedding link previews. */
    embedLinks?: boolean;
    /** Disallow sending polls. */
    sendPolls?: boolean;
    /** Disallow sending photos. */
    sendPhotos?: boolean;
    /** Disallow sending videos. */
    sendVideos?: boolean;
    /** Disallow sending round videos. */
    sendRoundvideos?: boolean;
    /** Disallow sending audio files. */
    sendAudios?: boolean;
    /** Disallow sending voice messages. */
    sendVoices?: boolean;
    /** Disallow sending documents. */
    sendDocs?: boolean;
    /** Disallow sending plain text messages. */
    sendPlain?: boolean;
    /** Disallow sending reactions. */
    sendReactions?: boolean;
    /** Disallow changing the chat info. */
    changeInfo?: boolean;
    /** Disallow inviting users. */
    inviteUsers?: boolean;
    /** Disallow pinning messages. */
    pinMessages?: boolean;
    /** Disallow managing forum topics. */
    manageTopics?: boolean;
    /** Disallow changing own rank. */
    editRank?: boolean;
    /** Disallow managing linked peers. */
    manageLinkedPeers?: boolean;
}

function toBannedRights(
    params: EditBannedParams | Api.ChatBannedRights
): Api.ChatBannedRights {
    if (params instanceof Api.ChatBannedRights) {
        return params;
    }
    const { untilDate, ...rights } = params;
    return new Api.ChatBannedRights({
        ...rights,
        untilDate:
            untilDate instanceof Date
                ? Math.floor(untilDate.getTime() / 1000)
                : untilDate || 0,
    });
}

/** @hidden */
export async function editBanned(
    client: TelegramClient,
    entity: EntityLike,
    participant: EntityLike,
    params: EditBannedParams | Api.ChatBannedRights = { viewMessages: true }
) {
    const channel = await client.getInputEntity(entity);
    const peer = await client.getInputEntity(participant);
    return client.invoke(
        new Api.channels.EditBanned({
            channel: channel,
            participant: peer,
            bannedRights: toBannedRights(params),
        })
    );
}

/** Admin rights to grant with {@link TelegramClient.editAdmin}. Every unset right stays revoked. */
export interface EditAdminParams {
    /** Allow changing the chat info. */
    changeInfo?: boolean;
    /** Allow posting messages (channels only). */
    postMessages?: boolean;
    /** Allow editing messages (channels only). */
    editMessages?: boolean;
    /** Allow deleting messages of other users. */
    deleteMessages?: boolean;
    /** Allow banning users. */
    banUsers?: boolean;
    /** Allow inviting users. */
    inviteUsers?: boolean;
    /** Allow pinning messages. */
    pinMessages?: boolean;
    /** Allow adding other admins. */
    addAdmins?: boolean;
    /** Send messages anonymously, as the group itself (supergroups only). */
    anonymous?: boolean;
    /** Allow managing group calls. */
    manageCall?: boolean;
    /** Set for admins with no other rights, to display them in the admin list. */
    other?: boolean;
    /** Allow managing forum topics. */
    manageTopics?: boolean;
    /** Allow posting stories. */
    postStories?: boolean;
    /** Allow editing stories. */
    editStories?: boolean;
    /** Allow deleting stories. */
    deleteStories?: boolean;
    /** Allow managing direct-messages channels. */
    manageDirectMessages?: boolean;
    /** Allow changing admin ranks. */
    manageRanks?: boolean;
    /** Allow managing linked peers. */
    manageLinkedPeers?: boolean;
    /** Custom admin rank (badge shown instead of "admin"). */
    rank?: string;
}

function toAdminRights(params: EditAdminParams | Api.ChatAdminRights): { adminRights: Api.ChatAdminRights; rank: string | undefined } {
    if (params instanceof Api.ChatAdminRights) return { adminRights: params, rank: undefined };
    const { rank, ...rights } = params;
    return { adminRights: new Api.ChatAdminRights(rights), rank };
}

function grantsRights(params: EditAdminParams | Api.ChatAdminRights): boolean {
    if (params instanceof Api.ChatAdminRights) return true;
    return Object.entries(params).some(([right, isGranted]) => right !== "rank" && isGranted === true);
}

/** @hidden */
export async function editAdmin(
    client: TelegramClient,
    entity: EntityLike,
    participant: EntityLike,
    params: EditAdminParams | Api.ChatAdminRights
) {
    const peer = await client.getInputEntity(entity);
    const user = await client.getInputEntity(participant);
    if (helpers._entityType(peer) === helpers._EntityType.CHAT) {
        const chatId = returnBigInt(utils.getPeerId(peer, false));
        return client.invoke(new Api.messages.EditChatAdmin({ chatId, userId: user, isAdmin: grantsRights(params) }));
    }
    return client.invoke(new Api.channels.EditAdmin({ channel: peer, userId: user, ...toAdminRights(params) }));
}

/** @hidden */
export async function editChatDefaultBannedRights(
    client: TelegramClient,
    entity: EntityLike,
    params: EditBannedParams | Api.ChatBannedRights
) {
    const peer = await client.getInputEntity(entity);
    return client.invoke(
        new Api.messages.EditChatDefaultBannedRights({
            peer: peer,
            bannedRights: toBannedRights(params),
        })
    );
}

/** @hidden */
export async function getParticipant(
    client: TelegramClient,
    entity: EntityLike,
    participant: EntityLike
): Promise<Api.channels.ChannelParticipant> {
    const channel = await client.getInputEntity(entity);
    if (helpers._entityType(channel) !== helpers._EntityType.CHANNEL) {
        throw new Error(
            "getParticipant is only available for channels and supergroups; use getParticipants for small group chats"
        );
    }
    const peer = await client.getInputEntity(participant);
    return client.api.channels.getParticipant({
        channel: utils.getInputChannel(channel),
        participant: peer,
    });
}

// endregion

// region chat info

/** @hidden */
export async function editTitle(
    client: TelegramClient,
    entity: EntityLike,
    title: string
) {
    const peer = await client.getInputEntity(entity);
    if (helpers._entityType(peer) === helpers._EntityType.CHAT) {
        return client.invoke(
            new Api.messages.EditChatTitle({
                chatId: returnBigInt(utils.getPeerId(peer, false)),
                title: title,
            })
        );
    }
    return client.api.channels.editTitle({ channel: utils.getInputChannel(peer), title: title });
}

async function toChatPhoto(client: TelegramClient, photo?: FileLike | Api.TypeInputChatPhoto): Promise<Api.TypeInputChatPhoto> {
    if (photo == undefined) return new Api.InputChatPhotoEmpty();
    if (
        photo instanceof Api.InputChatPhotoEmpty ||
        photo instanceof Api.InputChatUploadedPhoto ||
        photo instanceof Api.InputChatPhoto
    ) {
        return photo;
    }
    const file = await _uploadPhoto(client, photo as FileLike);
    if (!file) throw new Error(`Cannot use ${photo} as a chat photo`);
    return new Api.InputChatUploadedPhoto({ file });
}

/** @hidden */
export async function editPhoto(
    client: TelegramClient,
    entity: EntityLike,
    photo?: FileLike | Api.TypeInputChatPhoto
) {
    const peer = await client.getInputEntity(entity);
    const chatPhoto = await toChatPhoto(client, photo);
    if (helpers._entityType(peer) === helpers._EntityType.CHAT) {
        const chatId = returnBigInt(utils.getPeerId(peer, false));
        return client.invoke(new Api.messages.EditChatPhoto({ chatId, photo: chatPhoto }));
    }
    return client.invoke(new Api.channels.EditPhoto({ channel: peer, photo: chatPhoto }));
}

/** @hidden */
export async function editChatAbout(
    client: TelegramClient,
    entity: EntityLike,
    about: string
): Promise<boolean> {
    const peer = await client.getInputEntity(entity);
    return client.api.messages.editChatAbout({ peer: peer, about: about });
}

/** @hidden */
export async function toggleSlowMode(
    client: TelegramClient,
    entity: EntityLike,
    seconds: number = 0
) {
    const channel = await client.getInputEntity(entity);
    return client.api.channels.toggleSlowMode({
        channel: utils.getInputChannel(channel),
        seconds: seconds,
    });
}

// endregion

// region chat lifecycle

/** Parameters for {@link TelegramClient.createChannel}. */
export interface CreateChannelParams {
    /** The channel title. */
    title: string;
    /** The channel description. */
    about?: string;
    /** Create a supergroup instead of a broadcast channel. */
    megagroup?: boolean;
    /** Create a forum (requires `megagroup`). */
    forum?: boolean;
    /** Whether the group will be used to import messages from a foreign chat service. */
    forImport?: boolean;
    /** Geolocation of the supergroup (for geo chats). Requires `address`. */
    geoPoint?: Api.TypeInputGeoPoint;
    /** Physical address of the geo chat. */
    address?: string;
    /** Time-to-live of all messages that will be sent in the channel, in seconds. */
    ttlPeriod?: number;
}

/** @hidden */
export async function createChannel(
    client: TelegramClient,
    params: CreateChannelParams
): Promise<Api.Channel> {
    const result = await client.invoke(
        new Api.channels.CreateChannel({
            title: params.title,
            about: params.about || "",
            broadcast: !params.megagroup,
            megagroup: params.megagroup,
            forum: params.forum,
            forImport: params.forImport,
            geoPoint: params.geoPoint,
            address: params.address,
            ttlPeriod: params.ttlPeriod,
        })
    );
    const chats = "chats" in result ? result.chats : [];
    const channel = chats.find((chat): chat is Api.Channel => chat instanceof Api.Channel);
    if (!channel) throw new Error("Could not find the created channel in the response");
    return channel;
}

/** Parameters for {@link TelegramClient.createChat} (small group chats). */
export interface CreateChatParams {
    /** The chat title. */
    title: string;
    /** The users to invite into the chat. */
    users: EntitiesLike;
    /** Time-to-live of all messages that will be sent in the chat, in seconds. */
    ttlPeriod?: number;
}

/** @hidden */
export async function createChat(
    client: TelegramClient,
    params: CreateChatParams
): Promise<{ chat: Api.Chat; missingInvitees: Api.TypeMissingInvitee[] }> {
    const users: Api.TypeInputPeer[] = [];
    for (const user of params.users) users.push(await client.getInputEntity(user));
    const { updates, missingInvitees } = await client.invoke(
        new Api.messages.CreateChat({
            title: params.title,
            users,
            ttlPeriod: params.ttlPeriod,
        })
    );
    const chats = "chats" in updates ? updates.chats : [];
    const created = chats.find((chat): chat is Api.Chat => chat instanceof Api.Chat);
    if (!created) throw new Error("Could not find the created chat in the response");
    return { chat: created, missingInvitees };
}

/** @hidden */
export async function joinChannel(
    client: TelegramClient,
    entity: EntityLike
) {
    const channel = await client.getInputEntity(entity);
    return client.api.channels.joinChannel({ channel: utils.getInputChannel(channel) });
}

/** @hidden */
export async function importChatInvite(client: TelegramClient, link: string) {
    return client.api.messages.importChatInvite({
        hash: _parseInviteHash(link),
    });
}

/** @hidden */
export async function leaveChannel(client: TelegramClient, entity: EntityLike) {
    const channel = await client.getInputEntity(entity);
    return client.api.channels.leaveChannel({ channel: utils.getInputChannel(channel) });
}

/** Parameters for {@link TelegramClient.deleteHistory}. */
export interface DeleteHistoryParams {
    /** Delete only messages with IDs up to and including this one. Defaults to all. */
    maxId?: number;
    /** Delete the history for the other side as well (private chats and small groups: `revoke`; channels and supergroups: `forEveryone`). */
    revoke?: boolean;
    /** Only clear the history for the current user, without leaving the chat (private chats and small groups only). */
    justClear?: boolean;
    /** Only delete messages sent after this date (private chats and small groups only). */
    minDate?: number;
    /** Only delete messages sent before this date (private chats and small groups only). */
    maxDate?: number;
}

/** @hidden */
export async function deleteHistory(
    client: TelegramClient,
    entity: EntityLike,
    params: DeleteHistoryParams = {}
) {
    const peer = await client.getInputEntity(entity);
    if (helpers._entityType(peer) === helpers._EntityType.CHANNEL) {
        return client.api.channels.deleteHistory({
            channel: utils.getInputChannel(peer),
            maxId: params.maxId ?? 0,
            forEveryone: params.revoke,
        });
    }
    return client.api.messages.deleteHistory({
        peer: peer,
        maxId: params.maxId ?? 0,
        revoke: params.revoke,
        justClear: params.justClear,
        minDate: params.minDate,
        maxDate: params.maxDate,
    });
}

/** @hidden */
export async function editPeerFolders(
    client: TelegramClient,
    entity: EntityLike | EntityLike[],
    folderId: number
) {
    const folderPeers: Api.InputFolderPeer[] = [];
    for (const item of Array.isArray(entity) ? entity : [entity]) {
        folderPeers.push(new Api.InputFolderPeer({ peer: await client.getInputEntity(item), folderId }));
    }
    return client.invoke(new Api.folders.EditPeerFolders({ folderPeers }));
}

// endregion

/** Chat action names accepted by {@link TelegramClient.setTyping}. */
export type ChatActionType = keyof typeof CHAT_ACTIONS;

/** @hidden */
export async function setTyping(
    client: TelegramClient,
    entity: EntityLike,
    action: ChatActionType | Api.TypeSendMessageAction = "typing",
    params: { topMsgId?: number } = {}
): Promise<boolean> {
    const peer = await client.getInputEntity(entity);
    const resolved = typeof action === "string" ? CHAT_ACTIONS[action]?.() : action;
    if (!resolved) throw new Error(`Unknown chat action: ${action}`);
    return client.invoke(
        new Api.messages.SetTyping({
            peer: peer,
            action: resolved,
            topMsgId: params.topMsgId,
        })
    );
}

/** @hidden */
export function iterAdminLog(
    client: TelegramClient,
    entity: EntityLike,
    params: AdminLogParams = {}
) {
    return new _AdminLogIter(client, params.limit ?? Number.MAX_SAFE_INTEGER, {}, {
        entity: entity,
        ...params,
    });
}

/** @hidden */
export async function getAdminLog(
    client: TelegramClient,
    entity: EntityLike,
    params: AdminLogParams = {}
) {
    return (await iterAdminLog(client, entity, params).collect()) as TotalList<
        Api.ChannelAdminLogEvent
    >;
}
