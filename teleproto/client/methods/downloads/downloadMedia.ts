import { EntityLike, OutFile, ProgressCallback } from "../../../define";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { _downloadContact } from "./contacts";
import { _downloadDocument } from "./documents";
import type { DownloadCancelParams, progressCallback } from "./downloadFile";
import { _downloadPhoto } from "./photos";
import { _downloadWebDocument } from "./webDocuments";

export interface DownloadMediaInterface extends DownloadCancelParams {
    /**
     * Where the file goes; without it you get a Buffer. A stream is not waited for: what it has not passed on yet
     * stays in its memory, so use {@link TelegramClient.iterDownload} for slow readers.
     */
    outputFile?: OutFile;
    thumb?: number | Api.TypePhotoSize;
    progressCallback?: ProgressCallback;
}

function contentOf(media: unknown): unknown {
    if (!(media instanceof Api.MessageMediaWebPage && media.webpage instanceof Api.WebPage)) return media;
    return media.webpage.document || media.webpage.photo;
}

/** @hidden */
export async function downloadMedia(
    client: TelegramClient,
    messageOrMedia: Api.Message | Api.TypeMessageMedia,
    outputFile?: OutFile,
    thumb?: number | Api.TypePhotoSize,
    progressCallback?: ProgressCallback,
    extra?: DownloadCancelParams
): Promise<Buffer | string | undefined> {
    const message = messageOrMedia instanceof Api.Message ? messageOrMedia : undefined;
    const date = message ? message.date : Date.now();
    const msgData: [EntityLike, number] | undefined = message?.inputChat ? [message.inputChat, message.id] : undefined;
    const media = contentOf(message ? message.media : messageOrMedia);
    if (typeof media === "string") throw new Error("not implemented");
    if (media instanceof Api.UserProfilePhoto || media instanceof Api.ChatPhoto) {
        throw new Error(
            `${media.className} cannot be downloaded from the photo object alone its file location is bound to the owner: use client.downloadProfilePhoto(entity)`
        );
    }
    if (media instanceof Api.MessageMediaPhoto || media instanceof Api.Photo) {
        return _downloadPhoto(client, media, outputFile, date, thumb, progressCallback, extra, msgData);
    }
    if (media instanceof Api.MessageMediaDocument || media instanceof Api.Document) {
        return _downloadDocument(client, media, outputFile, date, thumb, progressCallback, msgData, extra);
    }
    if (media instanceof Api.MessageMediaContact) return _downloadContact(client, media, { outputFile, ...extra });
    if (media instanceof Api.WebDocument || media instanceof Api.WebDocumentNoProxy) {
        return _downloadWebDocument(client, media, { outputFile, progressCallback, ...extra });
    }
    if (!media) return undefined;
    throw new Error(`Cannot download media of type ${(media as { className?: string }).className ?? typeof media}`);
}
