import { FileLike } from "../../../define";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { _fileToMedia } from "./fileToMedia";

const PHOTO_NAME = /\.(?:jpe?g|png|gif|tif|bmp)$/i;

/** @hidden */
export async function _uploadPhoto(client: TelegramClient, file: FileLike): Promise<Api.TypeInputFile | undefined> {
    const { fileHandle } = await _fileToMedia(client, { file, asImage: true });
    if (fileHandle && fileHandle !== file && !PHOTO_NAME.test(fileHandle.name)) fileHandle.name += ".jpg";
    return fileHandle;
}
