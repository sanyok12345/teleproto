import { MediaAbortError } from "../../../errors";
import { generateRandomLong } from "../../../Helpers";
import { crypto } from "../../../platform";
import { Api } from "../../../tl";
import { CustomFile, type NamedBlob } from "../../files/upload/CustomFile";
import { BIG_FILE_SIZE, FileUploader } from "../../files/upload/FileUploader";
import { choosePartSize, MAX_PART_SIZE } from "../../files/balance/PartsManager";
import { rememberUpload, type UploadedFile } from "../../files/upload/uploadRegistry";
import { fingerprint, openUploadSource } from "../../files/upload/uploadSource";
import type { TelegramClient } from "../../TelegramClient";

export interface OnProgress {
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

function reporter(client: TelegramClient, onProgress?: OnProgress) {
    return (progress: number) => {
        const result = onProgress?.(progress) as Promise<void> | undefined;
        result?.catch?.((error) => client._log.warn(`The progress callback failed: ${error}`));
    };
}

/** @hidden */
export async function uploadFile(
    client: TelegramClient,
    { file, onProgress, workers = 0, maxBufferSize }: UploadFileParams
): Promise<Api.InputFile | Api.InputFileBig> {
    const { name, size } = file;
    const id = generateRandomLong(true);
    await client._files.learnAccount(size);
    const partSize = await partSizeFor(client, file);
    const bufferSize = maxBufferSize || MAX_BUFFER_SIZE;
    const content = await fingerprint(file);
    const source = await openUploadSource(file, size, bufferSize);
    const abort = new AbortController();
    const report = reporter(client, onProgress);
    let uploaded = 0;
    const uploader = new FileUploader(client._files, {
        fileId: id,
        size,
        partSize,
        dcId: client.session.dcId,
        maxInflight: workers > 0 ? workers : undefined,
        read: (offset, length) => source.read(offset, length),
        signal: abort.signal,
        onPart: () => (onProgress?.isCanceled ? abort.abort() : report(++uploaded / uploader.partCount)),
    });
    const { isBig, partCount: parts } = uploader;
    try {
        report(0);
        await uploader.run();
        const md5Checksum = isBig ? "" : crypto.hash("md5", await source.read(0, size)).toString("hex");
        const input = isBig ? new Api.InputFileBig({ id, parts, name }) : new Api.InputFile({ id, parts, name, md5Checksum });
        const { dcId } = client.session;
        rememberUpload(input, { fileId: id, size, partSize, partCount: parts, isBig, dcId, ...origin(file, size, bufferSize, content) });
        return input;
    } catch (error) {
        if (error instanceof MediaAbortError && onProgress?.isCanceled) throw new Error("USER_CANCELED");
        throw error;
    } finally {
        abort.abort();
        await source.close();
    }
}
