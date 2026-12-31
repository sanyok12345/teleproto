import { EntityLike } from "../../../define";
import { Api } from "../../../tl";
import { send } from "../../sending/send";
import type { TelegramClient } from "../../TelegramClient";
import { formatCaption, formatCaptions } from "./captions";
import { _fileToMedia } from "./fileToMedia";
import { sendAlbum } from "./sendAlbum";
import type { SendFileInterface } from "./SendFileInterface";
import { commonFields, copyOptions, destinationOf } from "./sendOptions";

/** @hidden */
export async function sendFile(client: TelegramClient, entity: EntityLike, params: SendFileInterface) {
    const options = copyOptions(params);
    const { file, forceDocument = false, scheduleRepeatPeriod, suggestedPost } = options;
    if (!file) throw new Error("You need to specify a file");
    const destination = await destinationOf(client, await client.getInputEntity(entity), options);
    if (Array.isArray(file)) return sendAlbum(client, destination, await formatCaptions(client, options), options);
    const [message, entities] = await formatCaption(client, options);
    const attributes = options.attributes as Api.TypeDocumentAttribute[] | undefined;
    const { media } = await _fileToMedia(client, { ...options, file, attributes, forceDocument });
    if (media == undefined) throw new Error(`Cannot use ${file} as file.`);
    const replyMarkup = client.buildReplyMarkup(options.buttons);
    const fields = await commonFields(client, destination, options);
    const request = new Api.messages.SendMedia({ ...fields, media, message, entities, replyMarkup, scheduleRepeatPeriod, suggestedPost });
    const [sent] = await send(client, request);
    return sent!;
}
