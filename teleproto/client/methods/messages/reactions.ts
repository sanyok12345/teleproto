import { Api } from "../../../tl";
import type { EntityLike } from "../../../define";
import type { TelegramClient } from "../../TelegramClient";

/** @hidden */
export async function sendReaction(
    client: TelegramClient,
    entity: EntityLike,
    messageId: number,
    reaction?: Api.TypeReaction[],
    big?: boolean,
    addToRecent?: boolean
) {
    return client.invoke(
        new Api.messages.SendReaction({
            peer: entity,
            msgId: messageId,
            reaction: reaction || [],
            big: big,
            addToRecent: addToRecent,
        })
    );
}

/** @hidden */
export async function getReactionUsers(
    client: TelegramClient,
    entity: EntityLike,
    messageId: number,
    params?: {
        reaction?: string | Api.TypeReaction;
        limit?: number;
        offset?: string;
    }
) {
    const { reaction, limit = 100, offset = "" } = params || {};
    return client.invoke(
        new Api.messages.GetMessageReactionsList({
            peer: entity,
            id: messageId,
            limit: limit,
            offset: offset,
            reaction:
                typeof reaction === "string"
                    ? new Api.ReactionEmoji({ emoticon: reaction })
                    : reaction,
        })
    );
}
