import type { EntitiesLike } from "../../../define";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";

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
