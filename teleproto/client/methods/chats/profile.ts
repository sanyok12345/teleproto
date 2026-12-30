import type { EntityLike, FileLike } from "../../../define";
import { _EntityType, _entityType, returnBigInt } from "../../../Helpers";
import { Api } from "../../../tl";
import { getInputChannel, getPeerId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import { _uploadPhoto } from "../uploads";

/** @hidden */
export async function editTitle(
    client: TelegramClient,
    entity: EntityLike,
    title: string
) {
    const peer = await client.getInputEntity(entity);
    if (_entityType(peer) === _EntityType.CHAT) {
        return client.invoke(
            new Api.messages.EditChatTitle({
                chatId: returnBigInt(getPeerId(peer, false)),
                title: title,
            })
        );
    }
    return client.api.channels.editTitle({ channel: getInputChannel(peer), title: title });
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
    if (_entityType(peer) === _EntityType.CHAT) {
        const chatId = returnBigInt(getPeerId(peer, false));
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
        channel: getInputChannel(channel),
        seconds: seconds,
    });
}
