import { isArrayLike } from "../../Helpers";
import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { isMessage } from "../../messages/messageIds";
import { collectEntities } from "../../peers/entityMap";
import { updatesOf } from "../updates/state/updateKinds";
import { isOfChat } from "./chatPeer";
import { describeReply } from "./describeReply";
import { SentMessages } from "./SentMessages";

function isAnswerTo(client: TelegramClient, request: any, update: Api.TypeUpdate, message: Api.TypeMessage): boolean {
    const isEdit = request instanceof Api.messages.EditMessage;
    if (!isEdit && (update instanceof Api.UpdateNewMessage || update instanceof Api.UpdateNewChannelMessage)) return true;
    if (message.id !== request.id) return false;
    return update instanceof Api.UpdateQuickReplyMessage || isOfChat(client, message, request.peer);
}

export type ResponseMessage = Api.TypeMessage | Map<number, Api.Message> | (Api.Message | undefined)[] | undefined;

/** @hidden */
export function _getResponseMessage(client: TelegramClient, request: any, result: any, inputChat: any): ResponseMessage {
    if (!(result instanceof Api.Updates || result instanceof Api.UpdatesCombined || result instanceof Api.UpdateShort)) {
        return undefined;
    }
    const randomId = isArrayLike(request) ? request : request.randomId;
    if (randomId) {
        const { list } = new SentMessages(client, { ...request, randomId }, inputChat, true).read(result, true);
        return isArrayLike(randomId) ? list : list[0];
    }
    for (const update of updatesOf(result)) {
        const { message } = update as { message?: Api.TypeMessage };
        if (!message || !isMessage(message) || !isAnswerTo(client, request, update, message)) continue;
        const chat = update instanceof Api.UpdateQuickReplyMessage ? new Api.InputPeerSelf() : inputChat;
        const found = message as Api.Message;
        const { users = [], chats = [] } = result as Partial<Api.Updates>;
        found._finishInit(client, collectEntities(users, chats), chat);
        if (update instanceof Api.UpdateNewScheduledMessage) found._scheduled = true;
        return found;
    }
    if (request instanceof Api.messages.EditMessage) {
        client._log.warn(`${request.className}: the message is not in the reply (${describeReply(result)})`);
    }
    return undefined;
}
