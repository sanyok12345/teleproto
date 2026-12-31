import { EntityLike } from "../../../define";
import { Api } from "../../../tl";
import { getInputMedia } from "../../../Utils";
import { send } from "../../sending/send";
import type { TelegramClient } from "../../TelegramClient";
import { formatCaptions, type FormattedCaption } from "./captions";
import { _fileToMedia } from "./fileToMedia";
import type { SendFileInterface } from "./SendFileInterface";
import { commonFields, copyOptions, type Destination, destinationOf, type SendOptions } from "./sendOptions";

async function uploadMedia(
    client: TelegramClient,
    peer: EntityLike,
    media: Api.TypeInputMedia,
    params: Pick<SendFileInterface, "spoiler" | "ttlSeconds" | "videoCover" | "videoTimestamp">
): Promise<Api.TypeInputMedia> {
    const isUploadable =
        media instanceof Api.InputMediaUploadedPhoto ||
        media instanceof Api.InputMediaPhotoExternal ||
        media instanceof Api.InputMediaUploadedDocument ||
        media instanceof Api.InputMediaDocumentExternal;
    if (!isUploadable) return media;
    const result = await client.invoke(new Api.messages.UploadMedia({ peer, media }));
    const { spoiler, ttlSeconds } = params;
    if (result instanceof Api.MessageMediaPhoto) return getInputMedia(result.photo, { spoiler, ttlSeconds });
    return result instanceof Api.MessageMediaDocument ? getInputMedia(result.document, params) : media;
}

async function albumMedia(client: TelegramClient, peer: Api.TypeInputPeer, captions: FormattedCaption[], options: SendOptions): Promise<Api.InputSingleMedia[]> {
    const files = Array.isArray(options.file) ? options.file : [options.file];
    const attributes = (options.attributes || []) as Api.TypeDocumentAttribute[][];
    const { forceDocument = false } = options;
    const nosoundVideo = options.nosoundVideo ?? true;
    const album: Api.InputSingleMedia[] = [];
    for (const [index, file] of files.entries()) {
        const { media } = await _fileToMedia(client, { ...options, file, attributes: attributes[index], forceDocument, nosoundVideo });
        if (media == undefined) throw new Error(`Cannot use ${file} as file.`);
        const [message, entities] = captions[index] ?? ["", []];
        album.push(new Api.InputSingleMedia({ media: await uploadMedia(client, peer, media, options), message, entities }));
    }
    return album;
}

export async function sendAlbum(
    client: TelegramClient,
    destination: Destination,
    captions: FormattedCaption[],
    options: SendOptions
): Promise<Api.Message> {
    const multiMedia = await albumMedia(client, destination.entity, captions, options);
    const request = new Api.messages.SendMultiMedia({ ...(await commonFields(client, destination, options)), multiMedia });
    return (await send(client, request)) as unknown as Api.Message;
}

/** @hidden */
export async function _sendAlbum(client: TelegramClient, entity: EntityLike, params: SendFileInterface) {
    const options = copyOptions(params);
    const peer = await client.getInputEntity(entity);
    const captions = await formatCaptions(client, options);
    return sendAlbum(client, await destinationOf(client, peer, options), captions, options);
}
