import type { EntityLike } from "../../define";
import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { peerOf } from "./chatPeer";

function replyHeader(client: TelegramClient, replyTo?: Api.TypeInputReplyTo): Api.TypeMessageReplyHeader | undefined {
    if (replyTo instanceof Api.InputReplyToStory) {
        return new Api.MessageReplyStoryHeader({ peer: peerOf(client, replyTo.peer)!, storyId: replyTo.storyId });
    }
    if (!(replyTo instanceof Api.InputReplyToMessage)) return undefined;
    const { replyToMsgId, topMsgId, replyToPeerId, quoteText, quoteEntities, quoteOffset, todoItemId, pollOption } = replyTo;
    return new Api.MessageReplyHeader({
        replyToMsgId,
        replyToTopId: topMsgId,
        replyToPeerId: replyToPeerId && peerOf(client, replyToPeerId),
        quote: quoteText ? true : undefined,
        quoteText,
        quoteEntities,
        quoteOffset,
        todoItemId,
        pollOption,
    });
}

export function shortSentMessage(
    client: TelegramClient,
    request: Api.messages.SendMessage,
    { id, date, out, media, entities, ttlPeriod }: Api.UpdateShortSentMessage,
    chat: EntityLike
): Api.Message {
    const peerId = peerOf(client, chat);
    const sender = request.sendAs ?? (peerId instanceof Api.PeerChannel ? undefined : new Api.InputPeerSelf());
    const message = new Api.Message({
        id,
        peerId,
        fromId: sender && peerOf(client, sender),
        replyTo: replyHeader(client, request.replyTo),
        message: request.message,
        date,
        out,
        media,
        entities,
        replyMarkup: request.replyMarkup,
        ttlPeriod,
        silent: request.silent,
        noforwards: request.noforwards,
        invertMedia: request.invertMedia,
        effect: request.effect,
    });
    message._finishInit(client, new Map(), chat);
    return message;
}
