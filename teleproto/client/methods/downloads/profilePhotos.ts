import * as utils from "../../../Utils";
import { EntityLike, OutFile } from "../../../define";
import { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import type { DownloadCancelParams } from "./downloadFile";

export interface DownloadProfilePhotoParams extends DownloadCancelParams {
    isBig?: boolean;
    outputFile?: OutFile;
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
