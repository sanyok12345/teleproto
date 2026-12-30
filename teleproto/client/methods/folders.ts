import type { EntityLike } from "../../define";
import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";

/** @hidden */
export async function getDialogFilters(
    client: TelegramClient
): Promise<Api.messages.DialogFilters> {
    return client.api.messages.getDialogFilters({});
}

/**
 * Creates, updates or deletes a dialog filter (chat folder).
 * Pass `filter: undefined` to delete the folder with the given ID.
 * @hidden
 */
export async function updateDialogFilter(
    client: TelegramClient,
    id: number,
    filter?: Api.TypeDialogFilter
): Promise<boolean> {
    return client.invoke(
        new Api.messages.UpdateDialogFilter({
            id: id,
            filter: filter,
        })
    );
}

/** @hidden */
export async function updateDialogFiltersOrder(
    client: TelegramClient,
    order: number[]
): Promise<boolean> {
    return client.api.messages.updateDialogFiltersOrder({ order: order });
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
