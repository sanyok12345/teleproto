import { Api } from "../../../tl";
import type { MessageIDLike } from "../../../define";
import { getMessageId } from "../../../Utils";
import type { TelegramClient } from "../../TelegramClient";
import { collectEntities, type EntityMap } from "../../updates/updateKinds";

export function messageIdOf(message: MessageIDLike): number {
    const id = getMessageId(message);
    if (id == undefined) throw new Error(`Cannot convert ${message} to a message ID`);
    return id;
}

export function finishMessage(client: TelegramClient, message: Api.TypeMessage, entities: EntityMap, chat?: Api.TypeInputPeer): Api.Message {
    const finished = message as Api.Message;
    try {
        finished._finishInit(client, entities, chat);
    } catch {}
    finished._entities = entities;
    return finished;
}

export function collectMessages(
    client: TelegramClient,
    { messages, users, chats }: Pick<Api.messages.Messages, "messages" | "users" | "chats">
): Api.Message[] {
    const entities = collectEntities(users, chats);
    return messages
        .filter((message) => !(message instanceof Api.MessageEmpty))
        .map((message) => finishMessage(client, message, entities));
}
