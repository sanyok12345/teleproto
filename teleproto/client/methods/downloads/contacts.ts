import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import type { DownloadMediaInterface } from "./downloadMedia";
import { saveWhole } from "./outputFiles";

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
