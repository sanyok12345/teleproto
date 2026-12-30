import type { EntityLike } from "../../../define";
import { _EntityType, _entityType, returnBigInt, sleep } from "../../../Helpers";
import { Api } from "../../../tl";
import { getPeerId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";

const KICK_PAUSE_MS = 500;

/** @hidden */
export async function kickParticipant(
    client: TelegramClient,
    entity: EntityLike,
    participant: EntityLike
) {
    const peer = await client.getInputEntity(entity);
    const user = await client.getInputEntity(participant);
    const type = _entityType(peer);
    if (type === _EntityType.CHAT) {
        const request = new Api.messages.DeleteChatUser({ chatId: returnBigInt(getPeerId(peer, false)), userId: user });
        return client._getResponseMessage(request, await client.invoke(request), entity);
    }
    if (type !== _EntityType.CHANNEL) throw new Error("You must pass either a channel or a chat");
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
    if (_entityType(peer) === _EntityType.CHAT) {
        const chatId = returnBigInt(getPeerId(peer, false));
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
