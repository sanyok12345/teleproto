import type { EntityLike } from "../../../define";
import { getInputChannel } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import { _parseInviteHash } from "../inviteLinks";

/** @hidden */
export async function joinChannel(
    client: TelegramClient,
    entity: EntityLike
) {
    const channel = await client.getInputEntity(entity);
    return client.api.channels.joinChannel({ channel: getInputChannel(channel) });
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
    return client.api.channels.leaveChannel({ channel: getInputChannel(channel) });
}
