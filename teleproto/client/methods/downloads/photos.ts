import * as utils from "../../../Utils";
import bigInt = require("big-integer");
import { EntityLike, OutFile } from "../../../define";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { type DownloadCancelParams, downloadFile, type progressCallback } from "./downloadFile";
import { getProperFilename, saveWhole } from "./outputFiles";
import { byteCount, getThumb } from "./photoSizes";

const UNKNOWN_PHOTO_SIZE = 512;

/** @hidden */
export async function _downloadCachedPhotoSize(
    size: Api.PhotoCachedSize | Api.PhotoStrippedSize,
    outputFile?: OutFile
): Promise<string | Buffer | undefined> {
    return saveWhole(size instanceof Api.PhotoStrippedSize ? utils.strippedPhotoToJpg(size.bytes) : size.bytes, outputFile);
}

/** @hidden */
export async function _downloadPhoto(
    client: TelegramClient,
    photo: Api.MessageMediaPhoto | Api.Photo,
    file?: OutFile,
    date?: number,
    thumb?: number | string | Api.TypePhotoSize,
    progressCallback?: progressCallback,
    extra?: DownloadCancelParams,
    msgData?: [EntityLike, number]
): Promise<Buffer | string | undefined> {
    const source = photo instanceof Api.MessageMediaPhoto ? photo.photo : photo;
    if (!(source instanceof Api.Photo)) return Buffer.alloc(0);
    const { id, accessHash, fileReference, dcId } = source;
    const size = getThumb([...(source.sizes || []), ...(source.videoSizes || [])], thumb);
    if (!size || size instanceof Api.PhotoSizeEmpty) return Buffer.alloc(0);
    const outputFile = getProperFilename(file, "photo", ".jpg", date || Date.now(), id);
    if (size instanceof Api.PhotoCachedSize || size instanceof Api.PhotoStrippedSize) return _downloadCachedPhotoSize(size, outputFile);
    const fileSize = "size" in size || size instanceof Api.PhotoSizeProgressive ? byteCount(size) : UNKNOWN_PHOTO_SIZE;
    const thumbSize = "type" in size ? size.type : "";
    return downloadFile(client, new Api.InputPhotoFileLocation({ id, accessHash, fileReference, thumbSize }), {
        outputFile,
        fileSize: bigInt(fileSize),
        progressCallback,
        dcId,
        msgData,
        signal: extra?.signal,
        requestTimeout: extra?.requestTimeout,
    });
}
