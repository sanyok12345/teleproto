import { Api } from "../../../tl";
import type { EntityLike } from "../../../define";
import type { TelegramClient } from "../../TelegramClient";
import bigInt = require("big-integer");
import { collectMessages } from "./messageObjects";

/** @hidden */
export async function getScheduledMessages(
    client: TelegramClient,
    entity: EntityLike,
    ids?: number | number[]
): Promise<Api.Message[]> {
    const peer = await client.getInputEntity(entity);
    const result =
        ids == undefined
            ? await client.api.messages.getScheduledHistory({
                  peer: peer,
                  hash: bigInt.zero,
              })
            : await client.api.messages.getScheduledMessages({
                  peer: peer,
                  id: Array.isArray(ids) ? ids : [ids],
              });
    if (!("messages" in result)) {
        return [];
    }
    const messages = collectMessages(client, result);
    for (const message of messages) message._scheduled = true;
    return messages;
}

/** @hidden */
export async function sendScheduledMessages(
    client: TelegramClient,
    entity: EntityLike,
    ids: number | number[]
): Promise<Api.Message[]> {
    const peer = await client.getInputEntity(entity);
    const result = await client.api.messages.sendScheduledMessages({
        peer: peer,
        id: Array.isArray(ids) ? ids : [ids],
    });
    if (!("updates" in result)) {
        return [];
    }
    const messages: Api.TypeMessage[] = [];
    for (const update of result.updates) {
        if (
            update instanceof Api.UpdateNewMessage ||
            update instanceof Api.UpdateNewChannelMessage ||
            update instanceof Api.UpdateNewScheduledMessage
        ) {
            messages.push(update.message);
        }
        if (update instanceof Api.UpdateNewScheduledMessage) (update.message as Api.Message)._scheduled = true;
    }
    return collectMessages(client, { messages, users: result.users, chats: result.chats });
}

/** @hidden */
export async function deleteScheduledMessages(
    client: TelegramClient,
    entity: EntityLike,
    ids: number | number[]
): Promise<void> {
    const peer = await client.getInputEntity(entity);
    await client.api.messages.deleteScheduledMessages({
        peer: peer,
        id: Array.isArray(ids) ? ids : [ids],
    });
}
