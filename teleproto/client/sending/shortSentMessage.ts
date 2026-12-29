import type { EntityLike } from "../../define";
import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { peerOf } from "./chatPeer";

export function shortSentMessage(
    client: TelegramClient,
    request: Api.messages.SendMessage,
    { id, date, out, media, entities, ttlPeriod }: Api.UpdateShortSentMessage,
    chat: EntityLike
): Api.Message {
    const message = new Api.Message({
        id,
        peerId: peerOf(client, chat),
        message: request.message,
        date,
        out,
        media,
        entities,
        replyMarkup: request.replyMarkup,
        ttlPeriod,
    });
    message._finishInit(client, new Map(), chat);
    return message;
}
