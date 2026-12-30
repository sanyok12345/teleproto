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

const MENTION_LINK = /^(?:@|\+|tg:\/\/user\?id=(\d+))/;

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
    } catch {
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

function readMarkup(
    client: TelegramClient,
    source: string,
    parseMode: false | string | ParseInterface | undefined
): [string, Api.TypeMessageEntity[]] {
    if (parseMode == undefined && client.parseMode) return client.parseMode.parse(source);
    if (!parseMode) return [source, []];
    if (typeof parseMode === "string") return client._sanitizeParseMode(parseMode).parse(source);
    return parseMode.parse(source);
}

/** @hidden */
export async function _parseMessageText(
    client: TelegramClient,
    message: string,
    parseMode: false | string | ParseInterface
): Promise<[string, Api.TypeMessageEntity[]]> {
    const source = typeof message === "string" ? message : String(message ?? "");
    const [text, entities] = readMarkup(client, source, parseMode);
    for (let i = entities.length - 1; i >= 0; i--) {
        const entity = entities[i];
        const link = entity instanceof Api.MessageEntityTextUrl && MENTION_LINK.exec(entity.url);
        if (!link) continue;
        const user = link[1] ? Number(link[1]) : entity.url;
        if (!(await _replaceWithMention(client, entities, i, user))) entities.splice(i, 1);
    }
    return _prepareText(client, text, entities);
}
