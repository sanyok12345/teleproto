import type { EntityLike } from "../../define";
import { isArrayLike } from "../../Helpers";
import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { collectEntities, isMessage, updatesOf } from "../updates/updateKinds";
import { isOfChat } from "./chatPeer";
import { describeReply } from "./describeReply";
import { SentMessages } from "./SentMessages";

function isAnswerTo(client: TelegramClient, request: any, update: Api.TypeUpdate, message: Api.TypeMessage): boolean {
    const isEdit = request instanceof Api.messages.EditMessage;
    if (!isEdit && (update instanceof Api.UpdateNewMessage || update instanceof Api.UpdateNewChannelMessage)) return true;
    if (message.id !== request.id) return false;
    return update instanceof Api.UpdateQuickReplyMessage || isOfChat(client, message, request.peer);
}

/** @hidden */
export function _getResponseMessage(client: TelegramClient, request: any, result: any, inputChat: EntityLike): any {
    const randomId = isArrayLike(request) ? request : request.randomId;
    if (randomId) {
        const { list } = new SentMessages(client, { ...request, randomId }, inputChat).read(result);
        return isArrayLike(randomId) ? list : list[0];
    }
    for (const update of updatesOf(result)) {
        const { message } = update as { message?: Api.TypeMessage };
        if (!message || !isMessage(message) || !isAnswerTo(client, request, update, message)) continue;
        const chat = update instanceof Api.UpdateQuickReplyMessage ? new Api.InputPeerSelf() : inputChat;
        const found = message as Api.Message;
        found._finishInit(client, collectEntities(result.users ?? [], result.chats ?? []), chat);
        if (update instanceof Api.UpdateNewScheduledMessage) found._scheduled = true;
        return found;
    }
    if (request instanceof Api.messages.EditMessage) {
        client._log.warn(`${request.className}: the message is not in the reply (${describeReply(result)})`);
    }
    return undefined;
}
