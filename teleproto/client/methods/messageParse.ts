import { getPeerId } from "../../Utils";
import { Api } from "../../tl";
import type { EntityLike } from "../../define";
import type { TelegramClient } from "../TelegramClient";
import * as utils from "../../Utils";
import { _EntityType, _entityType, isArrayLike } from "../../Helpers";
import bigInt = require("big-integer");
import { fromApiEntities, toApiEntities } from "../../formatting/api";
import { linkUserId } from "../../formatting/links/tgLinks";
import { checkedLink } from "../../formatting/links/url";
import type { TextEntity } from "../../formatting/model";
import { normalize } from "../../formatting/normalize/normalize";
import { outgoingEntities } from "../../formatting/normalize/outgoing";
import { isUserEntity } from "../../formatting/rules";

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

/** @hidden */
export function _getResponseMessage(
    client: TelegramClient,
    request: any,
    result: any,
    inputChat: any
) {
    let updates = [];

    let entities = new Map();
    if (result instanceof Api.UpdateShort) {
        updates = [result.update];
    } else if (
        result instanceof Api.Updates ||
        result instanceof Api.UpdatesCombined
    ) {
        updates = result.updates;
        for (const x of [...result.users, ...result.chats]) {
            entities.set(utils.getPeerId(x), x);
        }
    } else {
        return;
    }
    const randomToId = new Map<string, number>();
    const idToMessage = new Map<number, Api.Message>();
    let schedMessage;
    for (const update of updates) {
        if (update instanceof Api.UpdateMessageID) {
            randomToId.set(update.randomId!.toString(), update.id);
        } else if (
            update instanceof Api.UpdateNewChannelMessage ||
            update instanceof Api.UpdateNewMessage
        ) {
            (update.message as unknown as Api.Message)._finishInit(
                client,
                entities,
                inputChat
            );
            if ("randomId" in request || isArrayLike(request)) {
                idToMessage.set(
                    update.message.id,
                    update.message as unknown as Api.Message
                );
            } else {
                return update.message as unknown as Api.Message;
            }
        } else if (
            update instanceof Api.UpdateEditMessage &&
            "peer" in request &&
            _entityType(request.peer) != _EntityType.CHANNEL
        ) {
            (update.message as unknown as Api.Message)._finishInit(
                client,
                entities,
                inputChat
            );
            if ("randomId" in request) {
                idToMessage.set(
                    update.message.id,
                    update.message as unknown as Api.Message
                );
            } else if ("id" in request && request.id === update.message.id) {
                return update.message;
            }
        } else if (
            update instanceof Api.UpdateEditChannelMessage &&
            "peer" in request &&
            getPeerId(request.peer) ==
                getPeerId((update.message as unknown as Api.Message).peerId!)
        ) {
            if (request.id == update.message.id) {
                (update.message as unknown as Api.Message)._finishInit(
                    client,
                    entities,
                    inputChat
                );
                return update.message;
            }
        } else if (update instanceof Api.UpdateNewScheduledMessage) {
            (update.message as unknown as Api.Message)._finishInit(
                client,
                entities,
                inputChat
            );
            schedMessage = update.message as unknown as Api.Message;
            idToMessage.set(
                update.message.id,
                update.message as unknown as Api.Message
            );
        } else if (update instanceof Api.UpdateMessagePoll) {
            if (request.media.poll.id == update.pollId) {
                const m = new Api.Message({
                    id: request.id,
                    peerId: utils.getPeerId(request.peer),
                    media: new Api.MessageMediaPoll({
                        poll: update.poll!,
                        results: update.results,
                    }),
                    message: "",
                    date: 0,
                });
                m._finishInit(client, entities, inputChat);
                return m;
            }
        }
    }
    if (request == undefined) {
        return idToMessage;
    }
    let randomId;
    if (
        isArrayLike(request) ||
        typeof request == "number" ||
        bigInt.isInstance(request)
    ) {
        randomId = request;
    } else {
        randomId = request.randomId;
    }
    if (!randomId) {
        if (schedMessage) {
            return schedMessage;
        }
        client._log.warn(
            `No randomId in ${request} to map to. returning undefined for ${result} (Message was empty)`
        );
        return undefined;
    }
    if (!isArrayLike(randomId)) {
        let msg = idToMessage.get(randomToId.get(randomId.toString())!);
        if (!msg) {
            client._log.warn(
                `Request ${request.className} had missing message mapping ${result.className} (Message was empty)`
            );
        }
        return msg;
    }
    const final = [];
    let warned = false;
    for (const rnd of randomId) {
        const tmp = randomToId.get((rnd as any).toString());
        if (!tmp) {
            warned = true;
            break;
        }
        const tmp2 = idToMessage.get(tmp);
        if (!tmp2) {
            warned = true;
            break;
        }
        final.push(tmp2);
    }
    if (warned) {
        client._log.warn(
            `Request ${request.className} had missing message mapping ${result.className} (Message was empty)`
        );
    }
    const finalToReturn = [];
    for (const rnd of randomId) {
        finalToReturn.push(
            idToMessage.get(randomToId.get((rnd as any).toString())!)
        );
    }

    return finalToReturn;
}
