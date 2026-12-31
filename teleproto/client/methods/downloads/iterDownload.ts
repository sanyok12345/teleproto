import * as utils from "../../../Utils";
import bigInt = require("big-integer");
import { EntityLike } from "../../../define";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import { ChunkQueue } from "../../files/download/ChunkQueue";
import { FileDownloader } from "../../files/download/FileDownloader";
import { TransferAbort } from "../../files/TransferAbort";
import type { TelegramClient } from "../../TelegramClient";
import type { DownloadCancelParams } from "./downloadFile";
import { refreshFileLocation } from "./freshLocation";
import { MIN_CHUNK_SIZE, ONE_MB } from "./partSizes";

const DEFAULT_CHUNK_SIZE = 512 * 1024;
const AHEAD_BYTES = 4 * ONE_MB;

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

type DownloadableFile = Api.Message | Api.MessageMediaDocument | Api.MessageMediaPhoto | Api.TypeInputFileLocation;

function rangeOf({ requestSize, offset: from, limit }: IterDownloadParams) {
    const partSize = requestSize ?? DEFAULT_CHUNK_SIZE;
    if (!partSize || partSize % MIN_CHUNK_SIZE !== 0) throw new Error("requestSize must be divisible by 4096");
    const start = typeof from === "number" ? from : from?.toJSNumber() ?? 0;
    const precise = ONE_MB % partSize !== 0;
    const offset = precise ? start : start - (start % partSize);
    const skip = start - offset;
    return { partSize, precise, offset, skip, limit: limit === undefined ? undefined : limit + skip, aheadLimit: offset + 2 * partSize };
}

/**
 * Iterates over a file's contents chunk by chunk — streaming download
 * without buffering the whole file in memory.
 * @hidden
 */
export async function* iterDownload(client: TelegramClient, file: DownloadableFile, params: IterDownloadParams = {}): AsyncGenerator<Buffer, void, unknown> {
    const { location, dcId: homeDcId, size } = utils.getFileInfo(file);
    const { skip, ...range } = rangeOf(params);
    const dcId = params.dcId ?? homeDcId ?? client.session.dcId;
    const expectedSize = size?.toJSNumber();
    const message = file instanceof Api.Message && file.inputChat ? ([file.inputChat, file.id] as [EntityLike, number]) : undefined;
    const abort = new TransferAbort(params.signal);
    await client._files.learnAccount(expectedSize, abort.signal);
    const place = await client._files.takeDownloadPlace(dcId, expectedSize, abort.signal).catch((error) => {
        abort.end();
        throw error;
    });
    const chunks = new ChunkQueue(range.offset);
    const downloader = new FileDownloader(client._files, {
        ...range,
        location,
        dcId,
        kind: "download",
        expectedSize,
        signal: abort.signal,
        onActive: (active) => (active ? place.take() : place.give()),
        refreshLocation: message && (() => refreshFileLocation(client, location, message)),
        sink: chunks,
    });
    downloader.run().then(() => chunks.end(), (error) => chunks.end(error));
    const readAhead = Math.max(AHEAD_BYTES, 4 * range.partSize);
    let unwanted = skip;
    try {
        for (let chunk = await chunks.next(); chunk; chunk = await chunks.next()) {
            const wanted = unwanted ? chunk.subarray(unwanted) : chunk;
            unwanted = 0;
            if (wanted.length) yield wanted;
            downloader.setAheadLimit(chunks.position + readAhead);
        }
    } finally {
        abort.end();
        place.give();
    }
}
