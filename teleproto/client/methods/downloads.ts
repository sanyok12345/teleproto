import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { EntityLike, OutFile, ProgressCallback } from "../../define";
import * as utils from "../../Utils";
import bigInt = require("big-integer");
import { MediaAbortError } from "../../errors";
import { CheckedSink } from "../files/CheckedSink";
import { ChunkQueue } from "../files/ChunkQueue";
import { FileDownloader } from "../files/FileDownloader";
import { transferKindFor } from "../files/FileTransfers";
import { choosePartSize } from "../files/PartsManager";
import { pathInDirectory } from "../files/pathInDirectory";
import { isWriter, openTarget, WriterTarget, type DownloadTarget } from "../files/sinks";
import { TransferAbort } from "../files/TransferAbort";
import { Buffer, fs } from "../../platform";

export interface progressCallback {
    (
        downloaded: bigInt.BigInteger,
        fullSize: bigInt.BigInteger,
        ...args: any[]
    ): void;
    isCanceled?: boolean;
    /** Has no effect. */
    acceptsBuffer?: boolean;
}

export interface DownloadCancelParams {
    signal?: AbortSignal;
    requestTimeout?: number;
}

export interface DownloadFileParams extends DownloadCancelParams {
    outputFile?: OutFile;
    dcId?: number;
    fileSize?: bigInt.BigInteger;
    partSizeKb?: number;
    progressCallback?: progressCallback;
    msgData?: [EntityLike, number];
    verifyHashes?: boolean;
}

export interface DownloadProfilePhotoParams extends DownloadCancelParams {
    isBig?: boolean;
    outputFile?: OutFile;
}

const MIN_CHUNK_SIZE = 4096;
const ONE_MB = 1024 * 1024;
const ITER_AHEAD_BYTES = 4 * ONE_MB;
const UNKNOWN_PHOTO_SIZE = 512;

function explicitPartSize(partSizeKb?: number): number | undefined {
    if (!partSizeKb || partSizeKb <= 0) return undefined;
    const size = Math.min(Math.floor(partSizeKb * 1024), ONE_MB);
    if (size % MIN_CHUNK_SIZE !== 0) throw new Error("partSizeKb must be a multiple of 4 (KB)");
    return size;
}

/** @hidden */
export async function downloadFile(
    client: TelegramClient,
    inputLocation: Api.TypeInputFileLocation,
    {
        outputFile,
        partSizeKb,
        fileSize,
        progressCallback,
        dcId,
        msgData,
        verifyHashes,
        signal,
        requestTimeout,
    }: DownloadFileParams
): Promise<Buffer | string | undefined> {
    const info = utils.getFileInfo(inputLocation);
    const { location } = info;
    const dc = dcId ?? info.dcId ?? client.session.dcId;
    const totalSize = fileSize ?? info.size;
    const size = totalSize && totalSize.greater(0) ? totalSize.toJSNumber() : undefined;
    const partSize = explicitPartSize(partSizeKb) ?? choosePartSize(size, client._files.maxPartSize);
    let target: DownloadTarget | undefined = isWriter(outputFile) ? new WriterTarget(outputFile) : undefined;
    const abort = new TransferAbort(signal, requestTimeout);
    let release: (() => void) | undefined;
    let downloaded = 0;
    try {
        release = await client._files.acquireDownload(dc, size, abort.signal);
        target ??= await openTarget(outputFile, size);
        const checked = verifyHashes ? new CheckedSink(target, client, location, dc) : undefined;
        const downloader = new FileDownloader(client._files, {
            location,
            dcId: dc,
            kind: transferKindFor(size),
            size,
            partSize,
            cdn: client._files.cdnEnabled,
            onCdnUnavailable: (cdnDc, reason) => client._log.info(`CDN dc ${cdnDc} cannot be used (${reason}), downloading directly`),
            stagger: location instanceof Api.InputDocumentFileLocation && (size ?? 0) > ONE_MB,
            signal: abort.signal,
            sink: checked ?? target,
            refreshLocation: msgData ? () => refreshFileLocation(client, location, msgData) : undefined,
            onBytes: async (bytes) => {
                downloaded += bytes;
                if (progressCallback?.isCanceled) abort.abort();
                else if (progressCallback) await progressCallback(bigInt(downloaded), bigInt(size ?? downloaded));
            },
        });
        await downloader.run();
        await checked?.finish();
        return await target.close();
    } catch (error) {
        await target?.abort();
        if (release && error instanceof MediaAbortError && progressCallback?.isCanceled) return undefined;
        throw error;
    } finally {
        release?.();
        abort.end();
    }
}

async function refreshFileLocation(
    client: TelegramClient,
    location: Api.TypeInputFileLocation,
    [chat, id]: [EntityLike, number]
): Promise<Api.TypeInputFileLocation | undefined> {
    const [message] = await client.getMessages(chat, { ids: id });
    const media = (message?.media instanceof Api.MessageMediaWebPage ? message.media.webpage : message?.media) as { document?: object; photo?: object } | undefined;
    if (location instanceof Api.InputDocumentFileLocation || location instanceof Api.InputPhotoFileLocation) {
        const files = [media?.document, media?.photo].filter((file) => file instanceof Api.Document || file instanceof Api.Photo);
        const fresh = files.find((file) => location.id.equals(file.id));
        if (!fresh) return undefined;
        const Location = location.constructor as new (args: object) => Api.TypeInputFileLocation;
        return new Location({ ...location.originalArgs, fileReference: fresh.fileReference });
    }
    return undefined;
}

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

async function saveWhole(data: Buffer, outputFile?: OutFile): Promise<Buffer | string | undefined> {
    const target = await openTarget(outputFile, data.length);
    try {
        await target.write(0, data);
        return await target.close();
    } catch (error) {
        await target.abort();
        throw error;
    }
}

function cardText(text = ""): string {
    return text.replace(/[\\,;]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
}

/** @hidden */
export async function _downloadContact(
    _client: TelegramClient,
    media: Api.MessageMediaContact,
    args: DownloadMediaInterface
): Promise<Buffer | string | undefined> {
    const vcard =
        media.vcard ||
        [
            "BEGIN:VCARD",
            "VERSION:4.0",
            `N:${cardText(media.lastName)};${cardText(media.firstName)};;;`,
            `FN:${cardText([media.firstName, media.lastName].filter(Boolean).join(" "))}`,
            `TEL;TYPE=cell:${cardText(media.phoneNumber)}`,
            "END:VCARD",
        ].join("\r\n");
    return saveWhole(Buffer.from(vcard, "utf8"), args.outputFile);
}

const WEB_FILE_PART = 128 * 1024;
const WEB_FILE_DC_ID = 4;
const WEB_FILE_DC_ID_TEST = 2;

type WebDocumentParams = Pick<DownloadFileParams, "progressCallback" | "signal">;

async function fetchWebDocument(url: string, target: DownloadTarget, args: WebDocumentParams): Promise<void> {
    const response = await fetch(url, { signal: args.signal });
    if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Fetching ${url} failed with HTTP ${response.status}`);
    }
    const data = Buffer.from(await response.arrayBuffer());
    await target.write(0, data);
    await args.progressCallback?.(bigInt(data.length), bigInt(data.length));
}

async function readWebDocument(client: TelegramClient, media: Api.WebDocument, target: DownloadTarget, args: WebDocumentParams): Promise<boolean> {
    const dcId = client._config?.webfileDcId || (client._testServers ? WEB_FILE_DC_ID_TEST : WEB_FILE_DC_ID);
    const kind = transferKindFor(media.size);
    const location = new Api.InputWebFileLocation({ url: media.url, accessHash: media.accessHash });
    let offset = 0;
    for (;;) {
        const nextPart = () => new Api.upload.GetWebFile({ location, offset, limit: WEB_FILE_PART });
        const { bytes, size } = await client._files.run(kind, dcId, nextPart, args.signal);
        if (bytes.length) await target.write(offset, bytes);
        offset += bytes.length;
        await args.progressCallback?.(bigInt(offset), bigInt(size || media.size || offset));
        if (args.progressCallback?.isCanceled) return false;
        if (bytes.length < WEB_FILE_PART || (size && offset >= size)) return true;
    }
}

/** @hidden */
export async function _downloadWebDocument(
    client: TelegramClient,
    media: Api.WebDocument | Api.WebDocumentNoProxy,
    args: DownloadMediaInterface
): Promise<Buffer | string | undefined> {
    const target = await openTarget(args.outputFile, media.size || undefined);
    try {
        if (media instanceof Api.WebDocumentNoProxy) {
            await fetchWebDocument(media.url, target, args);
        } else if (!(await readWebDocument(client, media, target, args))) {
            await target.abort();
            return undefined;
        }
        return await target.close();
    } catch (error) {
        await target.abort();
        throw error;
    }
}

type AnySize = Api.TypePhotoSize | Api.TypeVideoSize;

function byteCount(size: AnySize): number {
    if (size instanceof Api.PhotoSizeProgressive) return Math.max(...size.sizes);
    if (size instanceof Api.PhotoStrippedSize || size instanceof Api.PhotoCachedSize) return size.bytes.length;
    return size instanceof Api.PhotoSize || size instanceof Api.VideoSize ? size.size : 0;
}

function getThumb(thumbs: AnySize[], thumb?: number | string | AnySize): AnySize | undefined {
    const usable = [...thumbs].sort((a, b) => byteCount(a) - byteCount(b)).filter((size) => !(size instanceof Api.PhotoPathSize));
    if (thumb == undefined) return usable.at(-1);
    if (typeof thumb === "number") return usable[thumb];
    if (typeof thumb === "string") return usable.find((size) => "type" in size && size.type === thumb);
    const isKnown =
        thumb instanceof Api.PhotoSize ||
        thumb instanceof Api.PhotoSizeProgressive ||
        thumb instanceof Api.PhotoCachedSize ||
        thumb instanceof Api.PhotoStrippedSize ||
        thumb instanceof Api.VideoSize;
    return isKnown ? thumb : undefined;
}

/** @hidden */
export async function _downloadCachedPhotoSize(
    size: Api.PhotoCachedSize | Api.PhotoStrippedSize,
    outputFile?: OutFile
): Promise<string | Buffer | undefined> {
    return saveWhole(size instanceof Api.PhotoStrippedSize ? utils.strippedPhotoToJpg(size.bytes) : size.bytes, outputFile);
}

function getProperFilename(
    file: OutFile | undefined,
    fileType: string,
    extension: string,
    date: number,
    fileId: bigInt.BigInteger
) {
    if (typeof file !== "string" || !fs.isDirectory(file)) return file;
    return pathInDirectory(file, fileType + date, extension, fileId.toString());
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

/** @hidden */
export async function downloadProfilePhoto(
    client: TelegramClient,
    entity: EntityLike,
    fileParams: DownloadProfilePhotoParams
): Promise<string | Buffer | undefined> {
    const owner = typeof entity === "object" && "photo" in entity ? entity : await client.getEntity(entity);
    if (!("photo" in owner)) throw new Error(`Could not get photo from ${owner.className}`);
    const { photo } = owner;
    if (!(photo instanceof Api.UserProfilePhoto || photo instanceof Api.ChatPhoto)) return Buffer.alloc(0);
    const hasHash = "accessHash" in owner && !!owner.accessHash;
    const location = new Api.InputPeerPhotoFileLocation({
        peer: utils.getInputPeer(owner, true, !hasHash),
        photoId: photo.photoId,
        big: fileParams.isBig,
    });
    return client.downloadFile(location, {
        outputFile: fileParams.outputFile,
        dcId: photo.dcId,
        signal: fileParams.signal,
        requestTimeout: fileParams.requestTimeout,
    });
}

/** Parameters for {@link TelegramClient.iterDownload}. */
export interface IterDownloadParams extends DownloadCancelParams {
    /** Byte offset to start downloading from. Must be divisible by 4096 unless `precise` handles it (it does by default). */
    offset?: bigInt.BigInteger | number;
    /** Stop after this many bytes (approximate — rounded up to whole chunks). */
    limit?: number;
    /**
     * Size of each downloaded chunk in bytes: a power of two from 4096 to 1 MB, 512 KB by default. With another multiple
     * of 4096 Telegram refuses the first chunk that crosses a border of 1 MB.
     */
    requestSize?: number;
    /** The DC to download from. Auto-corrected on FILE_MIGRATE. */
    dcId?: number;
}

/**
 * Iterates over a file's contents chunk by chunk — streaming download
 * without buffering the whole file in memory.
 * @hidden
 */
export async function* iterDownload(
    client: TelegramClient,
    file:
        | Api.Message
        | Api.MessageMediaDocument
        | Api.MessageMediaPhoto
        | Api.TypeInputFileLocation,
    params: IterDownloadParams = {}
): AsyncGenerator<Buffer, void, unknown> {
    const info = utils.getFileInfo(file);
    const { location } = info;
    const requestSize = params.requestSize ?? 512 * 1024;
    if (!requestSize || requestSize % MIN_CHUNK_SIZE !== 0) throw new Error("requestSize must be divisible by 4096");
    const offset = typeof params.offset === "number" ? params.offset : params.offset?.toJSNumber() ?? 0;
    const precise = ONE_MB % requestSize !== 0;
    const origin = precise ? offset : offset - (offset % requestSize);
    let skip = offset - origin;
    const readAhead = Math.max(ITER_AHEAD_BYTES, 4 * requestSize);
    const dc = params.dcId ?? info.dcId ?? client.session.dcId;
    const size = info.size?.toJSNumber();
    const abort = new TransferAbort(params.signal);
    const place = await client._files.takeDownloadPlace(dc, size, abort.signal).catch((error) => {
        abort.end();
        throw error;
    });
    const chat = file instanceof Api.Message ? file.inputChat : undefined;
    const chunks = new ChunkQueue(origin);
    const downloader = new FileDownloader(client._files, {
        location,
        dcId: dc,
        kind: "download",
        expectedSize: size,
        partSize: requestSize,
        offset: origin,
        limit: params.limit !== undefined ? params.limit + skip : undefined,
        aheadLimit: origin + 2 * requestSize,
        precise,
        signal: abort.signal,
        onActive: (active) => (active ? place.take() : place.give()),
        refreshLocation: chat ? () => refreshFileLocation(client, location, [chat, (file as Api.Message).id]) : undefined,
        sink: chunks,
    });
    downloader.run().then(() => chunks.end(), (error) => chunks.end(error));
    try {
        for (let chunk = await chunks.next(); chunk; chunk = await chunks.next()) {
            const wanted = skip ? chunk.subarray(skip) : chunk;
            skip = 0;
            if (wanted.length) yield wanted;
            downloader.setAheadLimit(chunks.position + readAhead);
        }
    } finally {
        abort.end();
        place.give();
    }
}
