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
import { CustomFile, isNamedBlob, type NamedBlob } from "../files/CustomFile";
import { BIG_FILE_SIZE, FileUploader, savePartRequest } from "../files/FileUploader";
import { findUploads, rememberUpload, type UploadedFile } from "../files/uploadRegistry";
import { fingerprint, openUploadSource, toUploadable } from "../files/uploadSource";
import { choosePartSize, MAX_PART_SIZE } from "../files/PartsManager";

export { CustomFile, type NamedBlob };

interface OnProgress {
    /** Gets the progress as a number from 0 to 1. */
    (progress: number): void;

    isCanceled?: boolean;
}

/** Parameters for {@link TelegramClient.uploadFile}. */
export interface UploadFileParams {
    /** A {@link CustomFile}, or any File / Blob that has a `name`. */
    file: NamedBlob | CustomFile;
    /** Limits how many parts are on their way at once. Leave it out for full speed (4 MB at once): a part of a file
     * up to 250 MB has only 64 KB, so with `workers: 1` a server 100 ms away gets no more than 640 KB per second. */
    workers?: number;
    /** Called with 0 at the start and after each uploaded part. Set `isCanceled` on it to stop the upload. */
    onProgress?: OnProgress;
    maxBufferSize?: number;
}

const MAX_BUFFER_SIZE = 20 * 1024 * 1024 - 1;
const TIMEOUT_PAUSE_MS = 2000;
const PHOTO_NAME = /\.(?:jpe?g|png|gif|tif|bmp)$/i;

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
    const maxBufferSize = fileParams.maxBufferSize || MAX_BUFFER_SIZE;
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
        onPart: () => (onProgress?.isCanceled ? abort.abort() : report(++uploaded / uploader.partCount)),
    });
    try {
        report(0);
        await uploader.run();
        const { isBig, partCount } = uploader;
        const input = isBig
            ? new Api.InputFileBig({ id: fileId, parts: partCount, name })
            : new Api.InputFile({ id: fileId, parts: partCount, name, md5Checksum: crypto.hash("md5", await source.read(0, size)).toString("hex") });
        const { dcId } = client.session;
        rememberUpload(input, { fileId, size, partSize, partCount, isBig, dcId, ...origin(file, size, maxBufferSize, content) });
        return input;
    } catch (error) {
        if (error instanceof MediaAbortError && onProgress?.isCanceled) throw new Error("USER_CANCELED");
        throw error;
    } finally {
        abort.abort();
        await source.close();
    }
}

async function saveAgain(client: TelegramClient, file: UploadedFile, part: number | "all"): Promise<void> {
    const source = await file.open();
    try {
        if (part === "all") {
            await new FileUploader(client._files, { ...file, read: (offset, length) => source.read(offset, length) }).run();
            return;
        }
        const offset = part * file.partSize;
        const bytes = await source.read(offset, Math.min(file.partSize, file.size - offset));
        await client._files.run("upload", file.dcId, () => savePartRequest(file, part, bytes));
    } finally {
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
        await saveAgain(client, file, part);
    }
    client._log.info(`Re-saved ${part === "all" ? "all parts" : `part ${part}`} of ${files.length} uploaded file(s)`);
    return true;
}

/** Parameters for {@link TelegramClient.sendFile}. */
export interface SendFileInterface {
    /**
     * What to send:
     * - a path on the disk, whose file name is used
     * - a Buffer, with the file name in a `name` property of its own
     * - a direct URL, Telegram downloads the file itself
     * - the media of another message
     * - a file uploaded with {@link TelegramClient.uploadFile}
     * - any {@link Api.TypeInputMedia}, for example {@link Api.InputMediaDice}
     * - a list of these, sent as an album
     */
    file: FileLike | FileLike[];
    /** The caption, or a list of captions for an album. */
    caption?: string | string[];
    /** Send the file as a document, even if its name ends like the name of an image or a video. */
    forceDocument?: boolean;
    /** Has no effect: the size is taken from the file. */
    fileSize?: number;
    /** Whether the existing draft should be cleared or not. */
    clearDraft?: boolean;
    /** Called with 0 at the start and after each uploaded part. Set `isCanceled` on it to stop the upload. */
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
    /** Attributes that override the inferred ones, like {@link Api.DocumentAttributeFilename}. An album takes a list for each file. */
    attributes?: Api.TypeDocumentAttribute[] | Api.TypeDocumentAttribute[][];
    /**
     * JPEG thumbnail of a document. Telegram ignores other formats, and pictures that are larger than about 20 KB or 320×320 pixels.
     * It also needs to know the dimensions of the media itself: pass them in `attributes` as {@link Api.DocumentAttributeVideo}.
     */
    thumb?: FileLike;
    /** If true the audio will be sent as a voice note. */
    voiceNote?: boolean;
    /** If true the video will be sent as a video note, also known as a round video message. */
    videoNote?: boolean;
    /**
     * Whether the video can be watched while it loads. Telegram supports this for formats like MP4, not for AVI or MKV:
     * convert these to MP4 first, or sending fails with `VIDEO_CONTENT_TYPE_INVALID`.
     */
    supportsStreaming?: boolean;
    /** See {@link TelegramClient.parseMode} for the allowed values. Markdown is used by default. */
    parseMode?: any;
    /** A list of message formatting entities. When provided, the parseMode is ignored. */
    formattingEntities?: Api.TypeMessageEntity[];
    /** Send the message without notifying people. Defaults to false. */
    silent?: boolean;
    /** When Telegram has to send the file, as a Unix time in seconds. Left out, it is sent at once. */
    scheduleDate?: number;
    /** For bots: a button, a row of buttons or a list of rows to show with the message. A ready {@link Api.TypeReplyMarkup} works too. */
    buttons?: MarkupLike;
    /** Same as `workers` of {@link UploadFileParams}: a limit, leave it out for full speed. */
    workers?: number;
    noforwards?: boolean;
    /**
     * Comments on this message of a broadcast channel: the file is sent to the linked group. Takes precedence over `replyTo`.
     * Fails with `MSG_ID_INVALID` if the channel has no linked group.
     */
    commentTo?: number | Api.Message;
    /** The thread to send the file to. */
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
    if (typeof shortcut === "string") return new Api.InputQuickReplyShortcut({ shortcut });
    if (typeof shortcut === "number") return new Api.InputQuickReplyShortcutId({ shortcutId: shortcut });
    return shortcut ?? undefined;
}

function isInputReplyTo(replyTo: MessageIDLike | Api.TypeInputReplyTo | undefined): replyTo is Api.TypeInputReplyTo {
    return typeof replyTo === "object" && replyTo?.SUBCLASS_OF_ID === unionId("InputReplyTo");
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
    if (isInputReplyTo(replyTo)) return replyTo;
    const messageId = getReplyId(replyTo, quote?.quickReplyShortcut);
    const threadId = getMessageId(topMsgId);
    const replyToMsgId = messageId ?? threadId;
    if (replyToMsgId == undefined) return undefined;
    return new Api.InputReplyToMessage({
        replyToMsgId,
        topMsgId: messageId == undefined ? undefined : threadId,
        quoteText: quote?.quoteText,
        quoteEntities: quote?.quoteEntities,
        quoteOffset: quote?.quoteOffset,
        replyToPeerId: quote?.replyToPeerId ? await client.getInputEntity(quote.replyToPeerId) : undefined,
    });
}

/** @hidden */
export async function _uploadPhoto(client: TelegramClient, file: FileLike): Promise<Api.TypeInputFile | undefined> {
    const { fileHandle } = await _fileToMedia(client, { file, asImage: true });
    if (fileHandle && fileHandle !== file && !PHOTO_NAME.test(fileHandle.name)) fileHandle.name += ".jpg";
    return fileHandle;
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

const OPTION_NAMES = [
    "file", "caption", "attributes", "buttons", "parseMode", "formattingEntities",
    "forceDocument", "progressCallback", "thumb", "voiceNote", "videoNote", "supportsStreaming", "workers",
    "spoiler", "ttlSeconds", "nosoundVideo", "videoCover", "videoTimestamp",
    "replyTo", "commentTo", "topMsgId", "quoteText", "quoteEntities", "quoteOffset", "replyToPeerId", "quickReplyShortcut",
    "silent", "scheduleDate", "scheduleRepeatPeriod", "clearDraft", "noforwards", "background", "updateStickersetsOrder",
    "allowPaidFloodskip", "allowPaidStars", "suggestedPost", "sendAs", "effect", "invertMedia",
] as const;

type SendOptions = Pick<SendFileInterface, (typeof OPTION_NAMES)[number]>;

function copyOptions(params: SendFileInterface): SendOptions {
    const options: { [name: string]: unknown } = {};
    for (const name of OPTION_NAMES) options[name] = params[name];
    return options as SendOptions;
}

interface Destination {
    entity: Api.TypeInputPeer;
    replyTo: SendOptions["replyTo"];
}

async function destinationOf(client: TelegramClient, entity: Api.TypeInputPeer, { commentTo, replyTo }: SendOptions): Promise<Destination> {
    return commentTo == undefined ? { entity, replyTo } : client.getCommentData(entity, commentTo);
}

type FormattedCaption = [text: string, entities: Api.TypeMessageEntity[]];

function formatCaption(client: TelegramClient, { caption, formattingEntities, parseMode }: SendOptions): Promise<FormattedCaption> {
    const text = (Array.isArray(caption) ? caption[0] : caption) || "";
    return formattingEntities == undefined ? _parseMessageText(client, text, parseMode) : _prepareText(client, text, formattingEntities);
}

async function formatCaptions(client: TelegramClient, { caption, formattingEntities, parseMode }: SendOptions): Promise<FormattedCaption[]> {
    const captions = Array.isArray(caption) ? caption : [caption || ""];
    const formatted: FormattedCaption[] = [];
    for (const [index, text] of captions.entries()) {
        const entities = index === 0 ? formattingEntities : undefined;
        formatted.push(entities ? await _prepareText(client, text || "", entities) : await _parseMessageText(client, text, parseMode));
    }
    return formatted;
}

async function sendAlbum(
    client: TelegramClient,
    destination: Destination,
    captions: FormattedCaption[],
    options: SendOptions
): Promise<Api.Message> {
    const { forceDocument = false, clearDraft = false, sendAs } = options;
    const files = Array.isArray(options.file) ? options.file : [options.file];
    const attributes = options.attributes || [];
    const multiMedia: Api.InputSingleMedia[] = [];
    for (const [index, file] of files.entries()) {
        const { media } = await _fileToMedia(client, {
            ...options,
            file,
            attributes: attributes[index] as Api.TypeDocumentAttribute[],
            forceDocument,
            nosoundVideo: options.nosoundVideo ?? true,
        });
        if (media == undefined) throw new Error(`Cannot use ${file} as file.`);
        const registered = await uploadMedia(client, destination.entity, media, options);
        const [message, entities] = captions[index] ?? ["", []];
        multiMedia.push(new Api.InputSingleMedia({ media: registered, message, entities }));
    }
    const request = new Api.messages.SendMultiMedia({
        peer: destination.entity,
        replyTo: await _toReplyObject(client, destination.replyTo, options.topMsgId, options),
        multiMedia,
        silent: options.silent,
        scheduleDate: options.scheduleDate,
        clearDraft,
        noforwards: options.noforwards,
        background: options.background,
        updateStickersetsOrder: options.updateStickersetsOrder,
        allowPaidFloodskip: options.allowPaidFloodskip,
        allowPaidStars: options.allowPaidStars,
        quickReplyShortcut: _toQuickReplyShortcut(options.quickReplyShortcut),
        sendAs: sendAs ? await client.getInputEntity(sendAs) : undefined,
        effect: options.effect,
        invertMedia: options.invertMedia,
    });
    return (await send(client, request)) as unknown as Api.Message;
}

/** @hidden */
export async function _sendAlbum(client: TelegramClient, entity: EntityLike, params: SendFileInterface) {
    const options = copyOptions(params);
    const peer = await client.getInputEntity(entity);
    const captions = await formatCaptions(client, options);
    return sendAlbum(client, await destinationOf(client, peer, options), captions, options);
}

/** @hidden */
export async function sendFile(client: TelegramClient, entity: EntityLike, params: SendFileInterface) {
    const options = copyOptions(params);
    const { file, forceDocument = false, clearDraft = false, sendAs } = options;
    if (!file) throw new Error("You need to specify a file");
    const destination = await destinationOf(client, await client.getInputEntity(entity), options);
    if (Array.isArray(file)) return sendAlbum(client, destination, await formatCaptions(client, options), options);
    const [message, entities] = await formatCaption(client, options);
    const attributes = options.attributes as Api.TypeDocumentAttribute[] | undefined;
    const { media } = await _fileToMedia(client, { ...options, file, attributes, forceDocument });
    if (media == undefined) throw new Error(`Cannot use ${file} as file.`);
    const replyMarkup = client.buildReplyMarkup(options.buttons);
    const request = new Api.messages.SendMedia({
        peer: destination.entity,
        media,
        replyTo: await _toReplyObject(client, destination.replyTo, options.topMsgId, options),
        message,
        entities,
        replyMarkup,
        silent: options.silent,
        scheduleDate: options.scheduleDate,
        scheduleRepeatPeriod: options.scheduleRepeatPeriod,
        clearDraft,
        noforwards: options.noforwards,
        background: options.background,
        updateStickersetsOrder: options.updateStickersetsOrder,
        allowPaidFloodskip: options.allowPaidFloodskip,
        allowPaidStars: options.allowPaidStars,
        quickReplyShortcut: _toQuickReplyShortcut(options.quickReplyShortcut),
        suggestedPost: options.suggestedPost,
        sendAs: sendAs ? await client.getInputEntity(sendAs) : undefined,
        effect: options.effect,
        invertMedia: options.invertMedia,
    });
    const [sent] = await send(client, request);
    return sent!;
}
