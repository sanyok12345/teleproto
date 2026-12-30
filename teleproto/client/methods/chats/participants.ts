import bigInt = require("big-integer");
import type { BigInteger } from "big-integer";
import type { Entity, EntityLike } from "../../../define";
import { _EntityType, _entityType, TotalList } from "../../../Helpers";
import { RequestIter } from "../../../requestIter";
import { Api } from "../../../tl";
import { getDisplayName, getInputChannel } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";

const MAX_PARTICIPANTS_CHUNK_SIZE = 200;

export type UserWithParticipant = Api.User & {
    participant?: Api.TypeChannelParticipant | Api.TypeChatParticipant;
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
    return [getDisplayName(entity), username].some((name) => name.toLowerCase().includes(query));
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
        const isChannel = _entityType(peer) === _EntityType.CHANNEL;
        this.query = search && (channelFilter || !isChannel) ? search.toLowerCase() : undefined;
        this.request = undefined;
        if (peer instanceof Api.InputPeerChat) return this.readChat(peer);
        if (!isChannel) return this.readUser(peer);
        if (showTotal) {
            const { fullChat } = await this.client.api.channels.getFullChannel({ channel: getInputChannel(peer) });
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
export async function getParticipant(
    client: TelegramClient,
    entity: EntityLike,
    participant: EntityLike
): Promise<Api.channels.ChannelParticipant> {
    const channel = await client.getInputEntity(entity);
    if (_entityType(channel) !== _EntityType.CHANNEL) {
        throw new Error(
            "getParticipant is only available for channels and supergroups; use getParticipants for small group chats"
        );
    }
    const peer = await client.getInputEntity(participant);
    return client.api.channels.getParticipant({
        channel: getInputChannel(channel),
        participant: peer,
    });
}
