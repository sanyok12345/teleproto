import * as utils from "../../../Utils";
import bigInt = require("big-integer");
import { EntityLike, OutFile, ProgressCallback } from "../../../define";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { type DownloadCancelParams, downloadFile, type progressCallback } from "./downloadFile";
import { getProperFilename } from "./outputFiles";
import { _downloadCachedPhotoSize } from "./photos";
import { byteCount, getThumb } from "./photoSizes";

/** @hidden */
export async function _downloadDocument(
    client: TelegramClient,
    doc: Api.MessageMediaDocument | Api.TypeDocument,
    outputFile: OutFile | undefined,
    date: number,
    thumb?: number | string | Api.TypePhotoSize,
    progressCallback?: ProgressCallback,
    msgData?: [EntityLike, number],
    extra?: DownloadCancelParams
): Promise<Buffer | string | undefined> {
    const document = doc instanceof Api.MessageMediaDocument ? doc.document : doc;
    if (!(document instanceof Api.Document)) return Buffer.alloc(0);
    const { id, accessHash, fileReference, dcId } = document;
    const isThumb = thumb != undefined;
    const [kind, extension] = isThumb ? ["photo", ".jpg"] : ["document", `.${utils.getExtension(document) || "bin"}`];
    const file = getProperFilename(outputFile, kind, extension, date, id);
    const size = isThumb ? getThumb(document.thumbs || [], thumb) : undefined;
    if (size instanceof Api.PhotoCachedSize || size instanceof Api.PhotoStrippedSize) return _downloadCachedPhotoSize(size, file);
    const thumbSize = size && "type" in size ? size.type : "";
    const thumbBytes = size ? byteCount(size) : 0;
    return downloadFile(client, new Api.InputDocumentFileLocation({ id, accessHash, fileReference, thumbSize }), {
        outputFile: file,
        fileSize: thumbBytes ? bigInt(thumbBytes) : document.size,
        progressCallback,
        dcId,
        msgData,
        signal: extra?.signal,
        requestTimeout: extra?.requestTimeout,
    });
}
