import { Api } from "../../tl";

import type { TelegramClient } from "../TelegramClient";
import { generateRandomLong, unionId } from "../../Helpers";
import { Buffer, crypto, fs } from "../../platform";
import { getInputMedia, getMessageId, getReplyId } from "../../Utils";
import { EntityLike, FileLike, MarkupLike, MessageIDLike } from "../../define";
import * as utils from "../../Utils";
import { _parseMessageText, _prepareText } from "./messageParse";
import { send } from "../sending/send";
import type { BigInteger } from "big-integer";
import { MediaAbortError, TimedOutError } from "../../errors";
import { pause } from "../pause";
import { BIG_FILE_SIZE, FileUploader } from "../files/FileUploader";
import { findUploads, rememberUpload, type UploadedFile, type UploadSource } from "../files/uploadRegistry";
import { choosePartSize, MAX_PART_SIZE } from "../files/PartsManager";

interface OnProgress {
    // Float between 0 and 1.
    (progress: number): void;

    isCanceled?: boolean;
}

/**
 * interface for uploading files.
 */
export interface UploadFileParams {
    /** A {@link CustomFile}, or any File / Blob that has a `name`.
     */
    file: NamedBlob | CustomFile;
    /** Limits how many parts are on their way at once. Leave it out for full speed (4 MB at once): a part of a file
     * up to 250 MB has only 64 KB, so with `workers: 1` a server 100 ms away gets no more than 640 KB per second. */
    workers?: number;
    /** a progress callback for the upload. */
    onProgress?: OnProgress;
    maxBufferSize?: number;
}

export interface NamedBlob {
    name: string;
    size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

function isNamedBlob(value: unknown): value is NamedBlob {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as NamedBlob).arrayBuffer === "function" &&
        typeof (value as NamedBlob).name === "string" &&
        typeof (value as NamedBlob).size === "number"
    );
}

/**
 * A custom file class compatible with File-like upload shape.<br/>
 * You should use this whenever you want to upload a file.
 */
export class CustomFile {
    /** The name of the file to be uploaded. This is what will be shown in telegram */
    name: string;
    /** The size of the file. this should be the exact size to not lose any information */
    size: number;
    /** The full path on the system to where the file is. this will be used to read the file from.<br/>
     * Can be left empty to use a buffer instead
     */
    path: string;
    /** in case of the no path a buffer can instead be passed instead to upload. */
    buffer?: Buffer;

    constructor(name: string, size: number, path: string, buffer?: Buffer) {
        this.name = name;
        this.size = size;
        this.path = path;
        this.buffer = buffer;
    }
}

const BUFFER_SIZE_20MB = 20 * 1024 * 1024;
const TIMEOUT_PAUSE_MS = 2000;
const PHOTO_NAME = /\.(?:jpe?g|png|gif|tif|bmp)$/i;

async function openUploadSource(file: NamedBlob | CustomFile, size: number, maxBufferSize: number): Promise<UploadSource> {
    if (size > maxBufferSize && file instanceof CustomFile && file.path) {
        const handle = await fs.open(file.path, "r");
        return {
            async read(offset, length) {
                const buffer = Buffer.allocUnsafe(length);
                let read = 0;
                while (read < length) {
                    const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
                    if (!bytesRead) throw new Error(`${file.path} ended at ${offset + read} bytes, expected ${size}`);
                    read += bytesRead;
                }
                return buffer;
            },
            close: () => handle.close(),
        };
    }
    if (size > maxBufferSize && file instanceof Blob) {
        return {
            read: async (offset, length) => Buffer.from(await file.slice(offset, offset + length).arrayBuffer()),
            close: async () => {},
        };
    }
    const content = await fileToBuffer(file);
    const buffer = file instanceof CustomFile && !file.buffer ? content : Buffer.from(content);
    return {
        read: async (offset, length) => buffer.subarray(offset, offset + length),
        close: async () => {},
    };
}

async function fingerprint(file: NamedBlob | CustomFile): Promise<string | undefined> {
    return file instanceof CustomFile && file.path ? fs.fingerprint(file.path).catch(() => undefined) : undefined;
}

function origin(file: NamedBlob | CustomFile, size: number, maxBufferSize: number, uploaded?: string): Pick<UploadedFile, "open" | "isUnchanged"> {
    return {
        open: () => openUploadSource(file, size, maxBufferSize),
        isUnchanged: async () => (await fingerprint(file)) === uploaded,
    };
}

async function partSizeFor(client: TelegramClient, { name, size }: NamedBlob | CustomFile): Promise<number> {
    const partSize = choosePartSize(size, client._files.maxPartSize);
    if (size <= BIG_FILE_SIZE) return partSize;
    const fullParts = Math.ceil(size / MAX_PART_SIZE);
    if (fullParts > (await client._files.maxUploadParts()) && client._premium === undefined) await client.getMe().catch(() => {});
    const maxParts = await client._files.maxUploadParts();
    if (fullParts > maxParts) {
        throw new Error(`${name} is ${size} bytes, larger than the ${maxParts * MAX_PART_SIZE} bytes this account can upload`);
    }
    return Math.ceil(size / partSize) > maxParts ? MAX_PART_SIZE : partSize;
}

/** @hidden */
export async function uploadFile(
    client: TelegramClient,
    fileParams: UploadFileParams
): Promise<Api.InputFile | Api.InputFileBig> {
    const { file, onProgress, workers } = fileParams;
    const { name, size } = file;
    const fileId = generateRandomLong(true);
    const partSize = await partSizeFor(client, file);
    const maxBufferSize = fileParams.maxBufferSize || BUFFER_SIZE_20MB - 1;
    const content = await fingerprint(file);
    const source = await openUploadSource(file, size, maxBufferSize);
    const abort = new AbortController();
    let uploaded = 0;
    const report = (progress: number) => {
        const result = onProgress?.(progress) as Promise<void> | undefined;
        result?.catch?.((error) => client._log.warn(`The progress callback failed: ${error}`));
    };
    const uploader = new FileUploader(client._files, {
        fileId,
        size,
        partSize,
        dcId: client.session.dcId,
        maxInflight: workers && workers > 0 ? workers : undefined,
        read: (offset, length) => source.read(offset, length),
        signal: abort.signal,
        onPart: () => {
            if (!onProgress) return;
            if (onProgress.isCanceled) {
                abort.abort();
                return;
            }
            report(++uploaded / uploader.partCount);
        },
    });
    try {
        report(0);
        await uploader.run();
        const parts = uploader.partCount;
        const input = uploader.isBig
            ? new Api.InputFileBig({ id: fileId, parts, name })
            : new Api.InputFile({ id: fileId, parts, name, md5Checksum: crypto.hash("md5", await source.read(0, size)).toString("hex") });
        rememberUpload(input, {
            fileId,
            size,
            partSize,
            partCount: parts,
            isBig: uploader.isBig,
            dcId: client.session.dcId,
            ...origin(file, size, maxBufferSize, content),
        });
        return input;
    } catch (error) {
        if (error instanceof MediaAbortError && onProgress?.isCanceled) throw new Error("USER_CANCELED");
        throw error;
    } finally {
        abort.abort();
        await source.close();
    }
}

/** @hidden */
export async function _resaveUploadedParts(client: TelegramClient, request: unknown, part: number | "all"): Promise<boolean> {
    const files = findUploads(request);
    if (!files.length) return false;
    for (const file of files) {
        if (part !== "all" && part >= file.partCount) continue;
        if (!(await file.isUnchanged())) {
            client._log.warn("An uploaded file has changed since, its missing parts cannot be saved again");
            return false;
        }
        const source = await file.open();
        try {
            if (part === "all") {
                await new FileUploader(client._files, { ...file, read: (offset, length) => source.read(offset, length) }).run();
                continue;
            }
            const offset = part * file.partSize;
            const bytes = await source.read(offset, Math.min(file.partSize, file.size - offset));
            await client._files.run("upload", file.dcId, () =>
                file.isBig
                    ? new Api.upload.SaveBigFilePart({ fileId: file.fileId, filePart: part, fileTotalParts: file.partCount, bytes })
                    : new Api.upload.SaveFilePart({ fileId: file.fileId, filePart: part, bytes })
            );
        } finally {
            await source.close();
        }
    }
    client._log.info(`Re-saved ${part === "all" ? "all parts" : `part ${part}`} of ${files.length} uploaded file(s)`);
    return true;
}

/**
 * Interface for sending files to a chat.
 */
export interface SendFileInterface {
    /** a file like object.
     *   - can be a localpath. the file name will be used.
     *   - can be a Buffer with a ".name" attribute to use as the file name.
     *   - can be an external direct URL. Telegram will download the file and send it.
     *   - can be an existing media from another message.
     *   - can be a handle to a file that was received by using {@link TelegramClient.uploadFile}
     *   - can be a list when using an album
     *   - can be {@link Api.TypeInputMedia} instance. For example if you want to send a dice you would use {@link Api.InputMediaDice}
     */
    file: FileLike | FileLike[];
    /** Optional caption for the sent media message. can be a list for albums*/
    caption?: string | string[];
    /** If left to false and the file is a path that ends with the extension of an image file or a video file, it will be sent as such. Otherwise always as a document. */
    forceDocument?: boolean;
    /** Has no effect: the size is taken from the file. */
    fileSize?: number;
    /** Whether the existing draft should be cleared or not. */
    clearDraft?: boolean;
    /** progress callback that will be called each time a new chunk is downloaded. */
    progressCallback?: OnProgress;
    /** Same as `replyTo` from {@link TelegramClient.sendMessage}. Also accepts a raw {@link Api.TypeInputReplyTo} for full control (stories, monoforums, todo items). */
    replyTo?: MessageIDLike | Api.TypeInputReplyTo;
    /** Quoted part of the message being replied to. Requires `replyTo`. */
    quoteText?: string;
    /** Formatting entities of the quote. Offsets are relative to `quoteText`. */
    quoteEntities?: Api.TypeMessageEntity[];
    /** Offset of the quote within the original message (UTF-16 code units). */
    quoteOffset?: number;
    /** Chat where the quoted message was sent, for quoting messages from other chats. */
    replyToPeerId?: EntityLike;
    /** Optional attributes that override the inferred ones, like {@link Api.DocumentAttributeFilename} and so on.*/
    attributes?: Api.TypeDocumentAttribute[] | Api.TypeDocumentAttribute[][];
    /** Optional JPEG thumbnail (for documents). Telegram will ignore this parameter unless you pass a .jpg file!<br/>
     * The file must also be small in dimensions and in disk size. Successful thumbnails were files below 20kB and 320x320px.<br/>
     *  Width/height and dimensions/size ratios may be important.
     *  For Telegram to accept a thumbnail, you must provide the dimensions of the underlying media through `attributes:` with DocumentAttributesVideo.
     */
    thumb?: FileLike;
    /** If true the audio will be sent as a voice note. */
    voiceNote?: boolean;
    /** If true the video will be sent as a video note, also known as a round video message.*/
    videoNote?: boolean;
    /** Whether the sent video supports streaming or not.<br/>
     *  Note that Telegram only recognizes as streamable some formats like MP4, and others like AVI or MKV will not work.<br/>
     *  You should convert these to MP4 before sending if you want them to be streamable. Unsupported formats will result in VideoContentTypeError. */
    supportsStreaming?: boolean;
    /** See the {@link parseMode} property for allowed values. Markdown parsing will be used by default. */
    parseMode?: any;
    /** A list of message formatting entities. When provided, the parseMode is ignored. */
    formattingEntities?: Api.TypeMessageEntity[];
    /** Whether the message should notify people in a broadcast channel or not. Defaults to false, which means it will notify them. Set it to True to alter this behaviour. */
    silent?: boolean;
    /**
     * If set, the file won't send immediately, and instead it will be scheduled to be automatically sent at a later time.
     */
    scheduleDate?: number;
    /**
     * The matrix (list of lists), row list or button to be shown after sending the message.<br/>
     * This parameter will only work if you have signed in as a bot. You can also pass your own ReplyMarkup here.
     */
    buttons?: MarkupLike;
    /** Same as `workers` of {@link UploadFileParams}: a limit, leave it out for full speed. */
    workers?: number;
    noforwards?: boolean;
    /** Similar to ``replyTo``, but replies in the linked group of a broadcast channel instead (effectively leaving a "comment to" the specified message).

     This parameter takes precedence over ``replyTo``.
     If there is no linked chat, `SG_ID_INVALID` is thrown.
     */
    commentTo?: number | Api.Message;
    /**
     * Used for threads to reply to a specific thread
     */
    topMsgId?: number | Api.Message;
    /** Send the file as a specific entity (channel/user). */
    sendAs?: EntityLike;
    /** Message effect ID (animation/visual effect). */
    effect?: BigInteger;
    /** If true, media will be shown below the text instead of above. */
    invertMedia?: boolean;
    /** Send this message as a background message. */
    background?: boolean;
    /** Whether the order of the user's sticker sets should be updated when a sticker is sent. */
    updateStickersetsOrder?: boolean;
    /** Bots only: if set, allows sending up to 1000 messages per second past the flood limits, at a Stars cost. */
    allowPaidFloodskip?: boolean;
    /** Stars to pay for sending a paid message, when the recipient charges for messages. */
    allowPaidStars?: BigInteger;
    /** Repeat period (in seconds) for recurring scheduled messages. Requires `scheduleDate`. */
    scheduleRepeatPeriod?: number;
    /** Add the message to a quick-reply shortcut instead of sending it. A shortcut name, shortcut ID, or a raw {@link Api.TypeInputQuickReplyShortcut}. */
    quickReplyShortcut?: string | number | Api.TypeInputQuickReplyShortcut;
    /** Suggested-post metadata for direct-messages channels. */
    suggestedPost?: Api.TypeSuggestedPost;
    /** Mark the media as spoiler (blurred until tapped). */
    spoiler?: boolean;
    /** Self-destruct timer for the media, in seconds. */
    ttlSeconds?: number;
    /** If true, the uploaded video has no sound (sent as a silent video). */
    nosoundVideo?: boolean;
    /** Custom cover photo for the video. */
    videoCover?: Api.TypeInputPhoto;
    /** Start playback timestamp of the video, in seconds. */
    videoTimestamp?: number;
}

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

/** @hidden */
export function _toQuickReplyShortcut(
    shortcut: string | number | Api.TypeInputQuickReplyShortcut | undefined
): Api.TypeInputQuickReplyShortcut | undefined {
    if (shortcut == undefined) {
        return undefined;
    }
    if (typeof shortcut === "string") {
        return new Api.InputQuickReplyShortcut({ shortcut });
    }
    if (typeof shortcut === "number") {
        return new Api.InputQuickReplyShortcutId({ shortcutId: shortcut });
    }
    return shortcut;
}

/** @hidden */
export async function _toReplyObject(
    client: TelegramClient,
    replyTo: MessageIDLike | Api.TypeInputReplyTo | undefined,
    topMsgId?: number | Api.Message,
    quote?: {
        quoteText?: string;
        quoteEntities?: Api.TypeMessageEntity[];
        quoteOffset?: number;
        replyToPeerId?: EntityLike;
        quickReplyShortcut?: string | number | Api.TypeInputQuickReplyShortcut;
    }
): Promise<Api.TypeInputReplyTo | undefined> {
    if (
        replyTo != undefined &&
        typeof replyTo === "object" &&
        (replyTo as any).SUBCLASS_OF_ID === unionId("InputReplyTo")
    ) {
        return replyTo as Api.TypeInputReplyTo;
    }
    const replyToMsgId = getReplyId(replyTo as MessageIDLike, quote?.quickReplyShortcut);
    const threadId = getMessageId(topMsgId);
    if (replyToMsgId == undefined && threadId == undefined) {
        return undefined;
    }
    return new Api.InputReplyToMessage({
        replyToMsgId: replyToMsgId ?? threadId!,
        topMsgId: replyToMsgId == undefined ? undefined : threadId,
        quoteText: quote?.quoteText,
        quoteEntities: quote?.quoteEntities,
        quoteOffset: quote?.quoteOffset,
        replyToPeerId: quote?.replyToPeerId
            ? await client.getInputEntity(quote.replyToPeerId)
            : undefined,
    });
}

async function toUploadable(file: FileLike): Promise<NamedBlob | CustomFile | undefined> {
    if (typeof file === "string") return new CustomFile(fs.basename(file), await fs.size(file), file);
    if (isNamedBlob(file) || file instanceof CustomFile) return file;
    if (!Buffer.isBuffer(file)) return undefined;
    const { name } = file as { name?: unknown };
    return new CustomFile(typeof name === "string" ? name : "unnamed", file.length, "", file);
}

/** @hidden */
export async function _uploadPhoto(client: TelegramClient, file: FileLike): Promise<Api.TypeInputFile | undefined> {
    const { fileHandle } = await _fileToMedia(client, { file, asImage: true });
    if (fileHandle && fileHandle !== file && !PHOTO_NAME.test(fileHandle.name)) fileHandle.name += ".jpg";
    return fileHandle;
}

/** @hidden */
export async function _fileToMedia(
    client: TelegramClient,
    {
        file,
        forceDocument,
        fileSize,
        progressCallback,
        attributes,
        thumb,
        voiceNote = false,
        videoNote = false,
        supportsStreaming = false,
        mimeType,
        asImage,
        workers,
        spoiler,
        ttlSeconds,
        nosoundVideo,
        videoCover,
        videoTimestamp,
    }: FileToMediaInterface
): Promise<{
    fileHandle?: any;
    media?: Api.TypeInputMedia;
    image?: boolean;
}> {
    if (!file) {
        return { fileHandle: undefined, media: undefined, image: undefined };
    }
    const isImage = utils.isImage(file);

    if (asImage == undefined) {
        asImage = isImage && !forceDocument;
    }
    if (
        typeof file == "object" &&
        !Buffer.isBuffer(file) &&
        !(file instanceof Api.InputFile) &&
        !(file instanceof Api.InputFileBig) &&
        !(file instanceof CustomFile) &&
        !isNamedBlob(file) &&
        !("read" in file)
    ) {
        try {
            return {
                fileHandle: undefined,
                media: utils.getInputMedia(file, {
                    isPhoto: asImage,
                    attributes: attributes,
                    forceDocument: forceDocument,
                    voiceNote: voiceNote,
                    videoNote: videoNote,
                    supportsStreaming: supportsStreaming,
                    spoiler: spoiler,
                    ttlSeconds: ttlSeconds,
                    nosoundVideo: nosoundVideo,
                    videoCover: videoCover,
                    videoTimestamp: videoTimestamp,
                }),
                image: asImage,
            };
        } catch (e) {
            return {
                fileHandle: undefined,
                media: undefined,
                image: isImage,
            };
        }
    }
    let media;
    let fileHandle;

    if (file instanceof Api.InputFile || file instanceof Api.InputFileBig) {
        fileHandle = file;
    } else if (
        typeof file == "string" &&
        (file.startsWith("https://") || file.startsWith("http://"))
    ) {
        if (asImage) {
            media = new Api.InputMediaPhotoExternal({
                url: file,
                spoiler: spoiler,
                ttlSeconds: ttlSeconds,
            });
        } else {
            media = new Api.InputMediaDocumentExternal({
                url: file,
                spoiler: spoiler,
                ttlSeconds: ttlSeconds,
                videoCover: videoCover,
                videoTimestamp: videoTimestamp,
            });
        }
    } else if (!(typeof file == "string") || await fs.isFile(file)) {
        const createdFile = await toUploadable(file);
        if (!createdFile) {
            throw new Error(
                `Could not create file from ${JSON.stringify(file)}`
            );
        }
        fileHandle = await uploadFile(client, {
            file: createdFile,
            onProgress: progressCallback,
            workers: workers,
        });
    } else {
        throw new Error(`"Not a valid path nor a url ${file}`);
    }
    if (media != undefined) {
    } else if (fileHandle == undefined) {
        throw new Error(
            `Failed to convert ${file} to media. Not an existing file or an HTTP URL`
        );
    } else if (asImage) {
        media = new Api.InputMediaUploadedPhoto({
            file: fileHandle,
            spoiler: spoiler,
            ttlSeconds: ttlSeconds,
        });
    } else {
        // @ts-ignore
        let res = utils.getAttributes(file, {
            mimeType: mimeType,
            attributes: attributes,
            forceDocument: forceDocument && !isImage,
            voiceNote: voiceNote,
            videoNote: videoNote,
            supportsStreaming: supportsStreaming,
        });
        attributes = res.attrs;
        mimeType = res.mimeType;

        let uploadedThumb;
        if (thumb) {
            const createdThumb = await toUploadable(thumb);
            if (!createdThumb) {
                throw new Error(`Could not create file from ${file}`);
            }
            uploadedThumb = await uploadFile(client, { file: createdThumb, workers: 1 });
        }
        media = new Api.InputMediaUploadedDocument({
            file: fileHandle,
            mimeType: mimeType,
            attributes: attributes,
            thumb: uploadedThumb,
            forceFile: forceDocument && !isImage,
            spoiler: spoiler,
            ttlSeconds: ttlSeconds,
            nosoundVideo: nosoundVideo,
            videoCover: videoCover,
            videoTimestamp: videoTimestamp,
        });
    }
    return {
        fileHandle: fileHandle,
        media: media,
        image: asImage,
    };
}

async function registerMedia(client: TelegramClient, request: Api.messages.UploadMedia): Promise<Api.TypeMessageMedia> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await client.invoke(request);
        } catch (error) {
            if (!(error instanceof TimedOutError) || attempt >= client._requestRetries) throw error;
            await pause(client, TIMEOUT_PAUSE_MS);
        }
    }
}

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
    const result = await registerMedia(client, new Api.messages.UploadMedia({ peer, media }));
    const { spoiler, ttlSeconds } = params;
    if (result instanceof Api.MessageMediaPhoto) return getInputMedia(result.photo, { spoiler, ttlSeconds });
    return result instanceof Api.MessageMediaDocument ? getInputMedia(result.document, params) : media;
}

/** @hidden */
export async function _sendAlbum(
    client: TelegramClient,
    entity: EntityLike,
    {
        file,
        caption,
        formattingEntities,
        forceDocument = false,
        fileSize,
        clearDraft = false,
        progressCallback,
        replyTo,
        attributes,
        thumb,
        parseMode,
        voiceNote = false,
        videoNote = false,
        silent,
        supportsStreaming = false,
        scheduleDate,
        workers,
        noforwards,
        commentTo,
        topMsgId,
        sendAs,
        effect,
        invertMedia,
        background,
        updateStickersetsOrder,
        allowPaidFloodskip,
        allowPaidStars,
        quickReplyShortcut,
        quoteText,
        quoteEntities,
        quoteOffset,
        replyToPeerId,
        spoiler,
        ttlSeconds,
        nosoundVideo,
        videoCover,
        videoTimestamp,
    }: SendFileInterface
) {
    entity = await client.getInputEntity(entity);
    let files = [];
    if (!Array.isArray(file)) {
        files = [file];
    } else {
        files = file;
    }
    if (!Array.isArray(caption)) {
        if (!caption) {
            caption = "";
        }
        caption = [caption];
    }
    const captions: [string, Api.TypeMessageEntity[]][] = [];
    for (const [i, c] of caption.entries()) {
        if (i === 0 && formattingEntities) {
            captions.push(await _prepareText(client, c || "", formattingEntities));
        } else {
            captions.push(await _parseMessageText(client, c, parseMode));
        }
    }
    if (commentTo != undefined) {
        const discussionData = await client.getCommentData(entity, commentTo);
        entity = discussionData.entity;
        replyTo = discussionData.replyTo;
    }
    if (!attributes) {
        attributes = [];
    }

    let index = 0;
    const albumFiles: Api.InputSingleMedia[] = [];
    for (const file of files) {
        const { media } = await _fileToMedia(client, {
            file: file,
            forceDocument: forceDocument,
            fileSize: fileSize,
            progressCallback: progressCallback,
            // @ts-ignore
            attributes: attributes[index],
            thumb: thumb,
            voiceNote: voiceNote,
            videoNote: videoNote,
            supportsStreaming: supportsStreaming,
            workers: workers,
            spoiler: spoiler,
            ttlSeconds: ttlSeconds,
            nosoundVideo: nosoundVideo ?? true,
            videoCover: videoCover,
            videoTimestamp: videoTimestamp,
        });
        index++;
        const uploaded = await uploadMedia(client, entity, media!, { spoiler, ttlSeconds, videoCover, videoTimestamp });
        let text = "";
        let msgEntities: Api.TypeMessageEntity[] = [];
        if (captions.length) {
            [text, msgEntities] = captions.shift()!;
        }
        albumFiles.push(new Api.InputSingleMedia({ media: uploaded, message: text, entities: msgEntities }));
    }
    const replyObject = await _toReplyObject(client, replyTo, topMsgId, {
        quoteText,
        quoteEntities,
        quoteOffset,
        replyToPeerId,
        quickReplyShortcut,
    });

    const request = new Api.messages.SendMultiMedia({
        peer: entity,
        replyTo: replyObject,
        multiMedia: albumFiles,
        silent: silent,
        scheduleDate: scheduleDate,
        clearDraft: clearDraft,
        noforwards: noforwards,
        background: background,
        updateStickersetsOrder: updateStickersetsOrder,
        allowPaidFloodskip: allowPaidFloodskip,
        allowPaidStars: allowPaidStars,
        quickReplyShortcut: _toQuickReplyShortcut(quickReplyShortcut),
        sendAs: sendAs
            ? await client.getInputEntity(sendAs)
            : undefined,
        effect: effect,
        invertMedia: invertMedia,
    });
    return (await send(client, request)) as unknown as Api.Message;
}

/** @hidden */
export async function sendFile(
    client: TelegramClient,
    entity: EntityLike,
    {
        file,
        caption,
        forceDocument = false,
        fileSize,
        clearDraft = false,
        progressCallback,
        replyTo,
        attributes,
        thumb,
        parseMode,
        formattingEntities,
        voiceNote = false,
        videoNote = false,
        buttons,
        silent,
        supportsStreaming = false,
        scheduleDate,
        workers,
        noforwards,
        commentTo,
        topMsgId,
        sendAs,
        effect,
        invertMedia,
        background,
        updateStickersetsOrder,
        allowPaidFloodskip,
        allowPaidStars,
        scheduleRepeatPeriod,
        quickReplyShortcut,
        suggestedPost,
        quoteText,
        quoteEntities,
        quoteOffset,
        replyToPeerId,
        spoiler,
        ttlSeconds,
        nosoundVideo,
        videoCover,
        videoTimestamp,
    }: SendFileInterface
) {
    if (!file) {
        throw new Error("You need to specify a file");
    }
    if (!caption) {
        caption = "";
    }
    entity = await client.getInputEntity(entity);
    if (commentTo != undefined) {
        const discussionData = await client.getCommentData(entity, commentTo);
        entity = discussionData.entity;
        replyTo = discussionData.replyTo;
    }
    if (Array.isArray(file)) {
        return await _sendAlbum(client, entity, {
            file: file,
            caption: caption,
            formattingEntities: formattingEntities,
            replyTo: replyTo,
            parseMode: parseMode,
            attributes: attributes,
            silent: silent,
            scheduleDate: scheduleDate,
            supportsStreaming: supportsStreaming,
            clearDraft: clearDraft,
            forceDocument: forceDocument,
            noforwards: noforwards,
            topMsgId: topMsgId,
            fileSize: fileSize,
            progressCallback: progressCallback,
            workers: workers,
            thumb: thumb,
            voiceNote: voiceNote,
            videoNote: videoNote,
            sendAs: sendAs,
            effect: effect,
            invertMedia: invertMedia,
            background: background,
            updateStickersetsOrder: updateStickersetsOrder,
            allowPaidFloodskip: allowPaidFloodskip,
            allowPaidStars: allowPaidStars,
            quickReplyShortcut: quickReplyShortcut,
            quoteText: quoteText,
            quoteEntities: quoteEntities,
            quoteOffset: quoteOffset,
            replyToPeerId: replyToPeerId,
            spoiler: spoiler,
            ttlSeconds: ttlSeconds,
            nosoundVideo: nosoundVideo,
            videoCover: videoCover,
            videoTimestamp: videoTimestamp,
        });
    }
    if (Array.isArray(caption)) {
        caption = caption[0] || "";
    }
    let msgEntities;
    if (formattingEntities != undefined) {
        [caption, msgEntities] = await _prepareText(client, caption, formattingEntities);
    } else {
        [caption, msgEntities] = await _parseMessageText(
            client,
            caption,
            parseMode
        );
    }

    const { media } = await _fileToMedia(client, {
        file: file,
        forceDocument: forceDocument,
        fileSize: fileSize,
        progressCallback: progressCallback,
        // @ts-ignore
        attributes: attributes,
        thumb: thumb,
        voiceNote: voiceNote,
        videoNote: videoNote,
        supportsStreaming: supportsStreaming,
        workers: workers,
        spoiler: spoiler,
        ttlSeconds: ttlSeconds,
        nosoundVideo: nosoundVideo,
        videoCover: videoCover,
        videoTimestamp: videoTimestamp,
    });
    if (media == undefined) {
        throw new Error(`Cannot use ${file} as file.`);
    }
    const markup = client.buildReplyMarkup(buttons);
    const replyObject = await _toReplyObject(client, replyTo, topMsgId, {
        quoteText,
        quoteEntities,
        quoteOffset,
        replyToPeerId,
        quickReplyShortcut,
    });

    const request = new Api.messages.SendMedia({
        peer: entity,
        media: media,
        replyTo: replyObject,
        message: caption,
        entities: msgEntities,
        replyMarkup: markup,
        silent: silent,
        scheduleDate: scheduleDate,
        scheduleRepeatPeriod: scheduleRepeatPeriod,
        clearDraft: clearDraft,
        noforwards: noforwards,
        background: background,
        updateStickersetsOrder: updateStickersetsOrder,
        allowPaidFloodskip: allowPaidFloodskip,
        allowPaidStars: allowPaidStars,
        quickReplyShortcut: _toQuickReplyShortcut(quickReplyShortcut),
        suggestedPost: suggestedPost,
        sendAs: sendAs
            ? await client.getInputEntity(sendAs)
            : undefined,
        effect: effect,
        invertMedia: invertMedia,
    });
    const [sent] = await send(client, request);
    return sent!;
}

function fileToBuffer(file: NamedBlob | CustomFile): Promise<Buffer> | Buffer {
    if (file instanceof CustomFile) {
        if (file.buffer != undefined) {
            return file.buffer;
        } else {
            return fs.readFile(file.path) as unknown as Buffer;
        }
    } else if (isNamedBlob(file)) {
        return file.arrayBuffer().then((ab) => Buffer.from(ab));
    } else {
        throw new Error("Could not create buffer from file " + file);
    }
}