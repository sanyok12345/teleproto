import * as utils from "../../../Utils";
import bigInt = require("big-integer");
import { EntityLike, OutFile } from "../../../define";
import { MediaAbortError } from "../../../errors";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import { CheckedSink } from "../../files/download/CheckedSink";
import { FileDownloader } from "../../files/download/FileDownloader";
import { transferKindFor } from "../../files/FileTransfers";
import { choosePartSize } from "../../files/balance/PartsManager";
import { type DownloadTarget, isWriter, openTarget, WriterTarget } from "../../files/download/sinks";
import { TransferAbort } from "../../files/TransferAbort";
import type { TelegramClient } from "../../TelegramClient";
import { refreshFileLocation } from "./freshLocation";
import { MIN_CHUNK_SIZE, ONE_MB } from "./partSizes";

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

function explicitPartSize(partSizeKb?: number): number | undefined {
    if (!partSizeKb || partSizeKb <= 0) return undefined;
    const size = Math.min(Math.floor(partSizeKb * 1024), ONE_MB);
    if (size % MIN_CHUNK_SIZE !== 0) throw new Error("partSizeKb must be a multiple of 4 (KB)");
    return size;
}

interface WantedFile {
    location: Api.TypeInputFileLocation;
    dcId: number;
    size?: number;
    partSize: number;
}

function describeFile(client: TelegramClient, file: Api.TypeInputFileLocation, { dcId, fileSize, partSizeKb }: DownloadFileParams): WantedFile {
    const info = utils.getFileInfo(file);
    const total = fileSize ?? info.size;
    const size = total && total.greater(0) ? total.toJSNumber() : undefined;
    return {
        location: info.location,
        dcId: dcId ?? info.dcId ?? client.session.dcId,
        size,
        partSize: explicitPartSize(partSizeKb) ?? choosePartSize(size, client._files.maxPartSize),
    };
}

function byteCounter(progressCallback: progressCallback | undefined, size: number | undefined, abort: TransferAbort) {
    let downloaded = 0;
    return async (bytes: number) => {
        downloaded += bytes;
        if (progressCallback?.isCanceled) abort.abort();
        else await progressCallback?.(bigInt(downloaded), bigInt(size ?? downloaded));
    };
}

async function downloadTo(target: DownloadTarget, client: TelegramClient, file: WantedFile, params: DownloadFileParams, abort: TransferAbort): Promise<void> {
    const { location, dcId, size, partSize } = file;
    const { msgData, verifyHashes, progressCallback } = params;
    const checked = verifyHashes ? new CheckedSink(target, client, location, dcId) : undefined;
    const downloader = new FileDownloader(client._files, {
        location,
        dcId,
        kind: transferKindFor(size),
        size,
        partSize,
        cdn: client._files.cdnEnabled,
        onCdnUnavailable: (cdnDc, reason) => client._log.info(`CDN dc ${cdnDc} cannot be used (${reason}), downloading directly`),
        stagger: location instanceof Api.InputDocumentFileLocation && (size ?? 0) > ONE_MB,
        signal: abort.signal,
        sink: checked ?? target,
        refreshLocation: msgData && (() => refreshFileLocation(client, location, msgData)),
        onBytes: byteCounter(progressCallback, size, abort),
    });
    await downloader.run();
    await checked?.finish();
}

/** @hidden */
export async function downloadFile(client: TelegramClient, location: Api.TypeInputFileLocation, params: DownloadFileParams): Promise<Buffer | string | undefined> {
    const { outputFile, progressCallback, signal, requestTimeout } = params;
    const file = describeFile(client, location, params);
    let target: DownloadTarget | undefined = isWriter(outputFile) ? new WriterTarget(outputFile) : undefined;
    const abort = new TransferAbort(signal, requestTimeout);
    let release: (() => void) | undefined;
    try {
        release = await client._files.acquireDownload(file.dcId, file.size, abort.signal);
        target ??= await openTarget(outputFile, file.size);
        await downloadTo(target, client, file, params, abort);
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
