import { FileUploader, savePartRequest } from "../../files/upload/FileUploader";
import { findUploads, type UploadedFile } from "../../files/upload/uploadRegistry";
import type { TelegramClient } from "../../TelegramClient";

async function saveAgain(client: TelegramClient, file: UploadedFile, part: number | "all"): Promise<void> {
    const source = await file.open();
    try {
        if (part === "all") {
            await new FileUploader(client._files, { ...file, read: (offset, length) => source.read(offset, length) }).run();
            return;
        }
        const offset = part * file.partSize;
        const bytes = await source.read(offset, Math.min(file.partSize, file.size - offset));
        await client._files.run("upload", file.dcId, () => savePartRequest(file, part, bytes), undefined, bytes.length);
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
