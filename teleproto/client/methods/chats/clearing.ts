import type { EntityLike } from "../../../define";
import { _EntityType, _entityType } from "../../../Helpers";
import { getInputChannel } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";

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
    if (_entityType(peer) === _EntityType.CHANNEL) {
        return client.api.channels.deleteHistory({
            channel: getInputChannel(peer),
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
