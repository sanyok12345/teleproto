import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { _toQuickReplyShortcut, _toReplyObject } from "./replyTo";
import type { SendFileInterface } from "./SendFileInterface";

const OPTION_NAMES = [
    "file", "caption", "attributes", "buttons", "parseMode", "formattingEntities",
    "forceDocument", "progressCallback", "thumb", "voiceNote", "videoNote", "supportsStreaming", "workers",
    "spoiler", "ttlSeconds", "nosoundVideo", "videoCover", "videoTimestamp",
    "replyTo", "commentTo", "topMsgId", "quoteText", "quoteEntities", "quoteOffset", "replyToPeerId", "quickReplyShortcut",
    "silent", "scheduleDate", "scheduleRepeatPeriod", "clearDraft", "noforwards", "background", "updateStickersetsOrder",
    "allowPaidFloodskip", "allowPaidStars", "suggestedPost", "sendAs", "effect", "invertMedia",
] as const;

export type SendOptions = Pick<SendFileInterface, (typeof OPTION_NAMES)[number]>;

export function copyOptions(params: SendFileInterface): SendOptions {
    const options: { [name: string]: unknown } = {};
    for (const name of OPTION_NAMES) options[name] = params[name];
    return options as SendOptions;
}

export interface Destination {
    entity: Api.TypeInputPeer;
    replyTo: SendOptions["replyTo"];
}

export async function destinationOf(client: TelegramClient, entity: Api.TypeInputPeer, { commentTo, replyTo }: SendOptions): Promise<Destination> {
    return commentTo == undefined ? { entity, replyTo } : client.getCommentData(entity, commentTo);
}

export async function commonFields(client: TelegramClient, { entity: peer, replyTo }: Destination, options: SendOptions) {
    const { silent, scheduleDate, clearDraft = false, noforwards, background, updateStickersetsOrder } = options;
    const { allowPaidFloodskip, allowPaidStars, sendAs, effect, invertMedia } = options;
    return {
        peer,
        replyTo: await _toReplyObject(client, replyTo, options.topMsgId, options),
        silent,
        scheduleDate,
        clearDraft,
        noforwards,
        background,
        updateStickersetsOrder,
        allowPaidFloodskip,
        allowPaidStars,
        quickReplyShortcut: _toQuickReplyShortcut(options.quickReplyShortcut),
        sendAs: sendAs ? await client.getInputEntity(sendAs) : undefined,
        effect,
        invertMedia,
    };
}
