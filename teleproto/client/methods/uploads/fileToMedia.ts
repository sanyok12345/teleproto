import * as utils from "../../../Utils";
import { FileLike } from "../../../define";
import { Buffer, fs } from "../../../platform";
import { Api } from "../../../tl";
import { getInputMedia } from "../../../Utils";
import { CustomFile, isNamedBlob } from "../../files/upload/CustomFile";
import { toUploadable } from "../../files/upload/uploadSource";
import type { TelegramClient } from "../../TelegramClient";
import { type OnProgress, uploadFile } from "./uploadFile";

interface FileToMediaInterface {
    file: FileLike;
    forceDocument?: boolean;
    fileSize?: number;
    progressCallback?: OnProgress;
    attributes?: Api.TypeDocumentAttribute[];
    thumb?: FileLike;
    voiceNote?: boolean;
    videoNote?: boolean;
    supportsStreaming?: boolean;
    mimeType?: string;
    asImage?: boolean;
    workers?: number;
    spoiler?: boolean;
    ttlSeconds?: number;
    nosoundVideo?: boolean;
    videoCover?: Api.TypeInputPhoto;
    videoTimestamp?: number;
}

type MediaOptions = Omit<FileToMediaInterface, "file">;

type UploadedInput = Api.InputFile | Api.InputFileBig;

function isUploaded(file: FileLike): file is UploadedInput {
    return file instanceof Api.InputFile || file instanceof Api.InputFileBig;
}

function isMedia(file: FileLike): boolean {
    const isContent = typeof file !== "object" || Buffer.isBuffer(file) || file instanceof CustomFile || isNamedBlob(file) || "read" in file;
    return !isContent && !isUploaded(file);
}

function isUrl(file: FileLike): file is string {
    return typeof file === "string" && /^https?:\/\//.test(file);
}

function toInputMedia(media: FileLike, options: utils.GetInputMediaInterface): Api.TypeInputMedia | undefined {
    try {
        return getInputMedia(media, options);
    } catch {
        return undefined;
    }
}

function externalMedia(url: string, { asImage, spoiler, ttlSeconds, videoCover, videoTimestamp }: MediaOptions): Api.TypeInputMedia {
    return asImage
        ? new Api.InputMediaPhotoExternal({ url, spoiler, ttlSeconds })
        : new Api.InputMediaDocumentExternal({ url, spoiler, ttlSeconds, videoCover, videoTimestamp });
}

async function toInputFile(client: TelegramClient, file: FileLike, { progressCallback, workers }: MediaOptions): Promise<UploadedInput> {
    if (isUploaded(file)) return file;
    if (typeof file === "string" && !(await fs.isFile(file))) throw new Error(`"Not a valid path nor a url ${file}`);
    const uploadable = await toUploadable(file);
    if (!uploadable) throw new Error(`Could not create file from ${JSON.stringify(file)}`);
    return uploadFile(client, { file: uploadable, onProgress: progressCallback, workers });
}

async function uploadThumb(client: TelegramClient, thumb: FileLike): Promise<UploadedInput> {
    if (isUploaded(thumb)) return thumb;
    const uploadable = await toUploadable(thumb);
    if (!uploadable) throw new Error(`Could not create file from ${thumb}`);
    return uploadFile(client, { file: uploadable, workers: 1 });
}

async function uploadedDocument(
    client: TelegramClient,
    file: FileLike,
    fileHandle: UploadedInput,
    options: MediaOptions
): Promise<Api.TypeInputMedia> {
    const { forceDocument, thumb, spoiler, ttlSeconds, nosoundVideo, videoCover, videoTimestamp } = options;
    const { attrs, mimeType } = utils.getAttributes(file as string | CustomFile, options);
    return new Api.InputMediaUploadedDocument({
        file: fileHandle,
        mimeType,
        attributes: attrs,
        thumb: thumb ? await uploadThumb(client, thumb) : undefined,
        forceFile: forceDocument,
        spoiler,
        ttlSeconds,
        nosoundVideo,
        videoCover,
        videoTimestamp,
    });
}

/** @hidden */
export async function _fileToMedia(
    client: TelegramClient,
    { file, ...options }: FileToMediaInterface
): Promise<{
    fileHandle?: any;
    media?: Api.TypeInputMedia;
    image?: boolean;
}> {
    if (!file) return { fileHandle: undefined, media: undefined, image: undefined };
    const { forceDocument, spoiler, ttlSeconds } = options;
    const isImage = utils.isImage(file);
    const asImage = options.asImage ?? (isImage && !forceDocument);
    if (isMedia(file)) {
        const media = toInputMedia(file, { ...options, isPhoto: asImage });
        return { fileHandle: undefined, media, image: media ? asImage : isImage };
    }
    if (isUrl(file)) return { fileHandle: undefined, media: externalMedia(file, { ...options, asImage }), image: asImage };
    const fileHandle = await toInputFile(client, file, options);
    const media = asImage
        ? new Api.InputMediaUploadedPhoto({ file: fileHandle, spoiler, ttlSeconds })
        : await uploadedDocument(client, file, fileHandle, { ...options, forceDocument: forceDocument && !isImage });
    return { fileHandle, media, image: asImage };
}
