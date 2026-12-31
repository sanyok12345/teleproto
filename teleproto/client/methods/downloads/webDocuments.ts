import bigInt = require("big-integer");
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import { transferKindFor } from "../../files/FileTransfers";
import { type DownloadTarget, openTarget } from "../../files/download/sinks";
import type { TelegramClient } from "../../TelegramClient";
import type { DownloadFileParams } from "./downloadFile";
import type { DownloadMediaInterface } from "./downloadMedia";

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
