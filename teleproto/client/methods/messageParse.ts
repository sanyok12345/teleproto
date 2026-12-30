import { Api } from "../../tl";
import type { EntityLike } from "../../define";
import type { TelegramClient } from "../TelegramClient";
import * as utils from "../../Utils";
import bigInt = require("big-integer");
import { fromApiEntities, toApiEntities } from "../../formatting/api";
import { linkUserId } from "../../formatting/links/tgLinks";
import { checkedLink } from "../../formatting/links/url";
import type { TextEntity } from "../../formatting/model";
import { normalize } from "../../formatting/normalize/normalize";
import { outgoingEntities } from "../../formatting/normalize/outgoing";
import { isUserEntity } from "../../formatting/rules";

export { _getResponseMessage, type ResponseMessage } from "../sending/replyMessage";

export interface ParseInterface {
    parse: (message: string) => [string, Api.TypeMessageEntity[]];
    unparse: (text: string, entities: Api.TypeMessageEntity[]) => string;
}

export { DEFAULT_DELIMITERS } from "../../compat/extensions/markdown";
export type { messageEntities } from "../../compat/extensions/markdown";

/** @hidden */
export async function _replaceWithMention(
    client: TelegramClient,
    entities: Api.TypeMessageEntity[],
    i: number,
    user: EntityLike
) {
    try {
        entities[i] = new Api.InputMessageEntityMentionName({
            offset: entities[i].offset,
            length: entities[i].length,
            userId: utils.getInputUser(await client.getInputEntity(user)),
        });
        return true;
    } catch (e) {
        return false;
    }
}

type MentionEntity = Api.MessageEntityMentionName | Api.InputMessageEntityMentionName;

function isMention(entity: Api.TypeMessageEntity): entity is MentionEntity {
    return entity instanceof Api.MessageEntityMentionName || entity instanceof Api.InputMessageEntityMentionName;
}

function toOutgoingModel(entities: readonly Api.TypeMessageEntity[], mentions: MentionEntity[]): TextEntity[] {
    return entities.flatMap((entity): TextEntity[] => {
        const { offset, length } = entity;
        if (isMention(entity)) return [{ type: "mentionName", offset, length, userId: BigInt(mentions.push(entity)) }];
        if (entity instanceof Api.MessageEntityTextUrl) {
            return [{ type: "textUrl", offset, length, url: checkedLink(entity.url) || entity.url }];
        }
        return fromApiEntities([entity]).filter(isUserEntity);
    });
}

function fromOutgoingModel(entities: readonly TextEntity[], mentions: readonly MentionEntity[]): Api.TypeMessageEntity[] {
    return entities.flatMap((entity): Api.TypeMessageEntity[] => {
        if (entity.type !== "mentionName") return toApiEntities([entity]);
        const { offset, length } = entity;
        const mention = mentions[Number(entity.userId) - 1];
        return mention instanceof Api.InputMessageEntityMentionName
            ? [new Api.InputMessageEntityMentionName({ offset, length, userId: mention.userId })]
            : [new Api.MessageEntityMentionName({ offset, length, userId: mention.userId })];
    });
}

/** @hidden */
export async function _prepareText(
    client: TelegramClient,
    text: string,
    entities: readonly Api.TypeMessageEntity[],
    options: { trim?: boolean } = {}
): Promise<[string, Api.TypeMessageEntity[]]> {
    const resolved = entities.map((entity) => {
        const userId = entity instanceof Api.MessageEntityTextUrl ? linkUserId(entity.url) : undefined;
        return userId
            ? new Api.MessageEntityMentionName({ offset: entity.offset, length: entity.length, userId: bigInt(userId.toString()) })
            : entity;
    });
    for (const [i, entity] of resolved.entries()) {
        if (entity instanceof Api.MessageEntityMentionName) await _replaceWithMention(client, resolved, i, entity.userId);
    }
    const mentions: MentionEntity[] = [];
    const prepared = normalize({ text, entities: toOutgoingModel(resolved, mentions) }, { trim: options.trim });
    return [prepared.text, fromOutgoingModel(outgoingEntities(prepared.entities), mentions)];
}

/** @hidden */
export async function _parseMessageText(
    client: TelegramClient,
    message: string,
    parseMode: false | string | ParseInterface
): Promise<[string, Api.TypeMessageEntity[]]> {
    const source = typeof message === "string" ? message : String(message ?? "");
    if (parseMode == false) {
        return _prepareText(client, source, []);
    }
    if (parseMode == undefined) {
        if (client.parseMode == undefined) {
            return _prepareText(client, source, []);
        }
        parseMode = client.parseMode;
    } else if (typeof parseMode === "string") {
        parseMode = client._sanitizeParseMode(parseMode);
    }
    const [rawMessage, msgEntities] = parseMode.parse(source);
    for (let i = msgEntities.length - 1; i >= 0; i--) {
        const e = msgEntities[i];
        if (e instanceof Api.MessageEntityTextUrl) {
            const m = /^(?:@|\+|tg:\/\/user\?id=(\d+))/.exec(e.url);
            if (m) {
                const userIdOrUsername = m[1] ? Number(m[1]) : e.url;
                const isMention = await _replaceWithMention(
                    client,
                    msgEntities,
                    i,
                    userIdOrUsername
                );
                if (!isMention) {
                    msgEntities.splice(i, 1);
                }
            }
        }
    }
    return _prepareText(client, rawMessage, msgEntities);
}
