import type bigInt from "big-integer";
import { Api } from "../../tl";
import * as utils from "../../Utils";
import type { UpdateGap } from "./UpdateGap";

export type PtsUpdate = Api.TypeUpdate & { pts: number; ptsCount: number };

export type EntityMap = Map<string, Api.TypeUser | Api.TypeChat>;

export interface DispatchPayload {
    others: Api.TypeUpdate[] | null;
    entities?: EntityMap;
    missed?: boolean;
}

export type DeliveredUpdate = Api.TypeUpdate | UpdateGap;

export interface UpdateEnvelope {
    update: DeliveredUpdate;
    peers: EntityMap;
    missed: boolean;
}

const COMMON_PTS_UPDATES = new Set<Api.TypeUpdate["className"]>([
    "UpdateNewMessage",
    "UpdateDeleteMessages",
    "UpdateReadHistoryInbox",
    "UpdateReadHistoryOutbox",
    "UpdateWebPage",
    "UpdateReadMessagesContents",
    "UpdateEditMessage",
    "UpdatePinnedMessages",
    "UpdateMessageWidgetData",
]);

const CHANNEL_PTS_UPDATES = new Set<Api.TypeUpdate["className"]>([
    "UpdateNewChannelMessage",
    "UpdateEditChannelMessage",
    "UpdateDeleteChannelMessages",
    "UpdateChannelWebPage",
    "UpdatePinnedChannelMessages",
]);

export function isCommonPtsUpdate(update: Api.TypeUpdate): update is PtsUpdate {
    return COMMON_PTS_UPDATES.has(update.className) || (update.className === "UpdateFolderPeers" && update.pts > 0);
}

export function isChannelPtsUpdate(update: Api.TypeUpdate): update is PtsUpdate {
    return CHANNEL_PTS_UPDATES.has(update.className);
}

export function hasQts(update: Api.TypeUpdate): update is Api.TypeUpdate & { qts: number } {
    const qts = (update as { qts?: unknown }).qts;
    return typeof qts === "number" && qts > 0;
}

export function hasCommonPts(update: Api.TypeUpdate | Api.TypeUpdates): update is PtsUpdate {
    return (
        update instanceof Api.UpdateShortMessage ||
        update instanceof Api.UpdateShortChatMessage ||
        isCommonPtsUpdate(update as Api.TypeUpdate)
    );
}

export function updatesOf(input: Api.TypeUpdate | Api.TypeUpdates): Api.TypeUpdate[] {
    const { updates, update } = input as Partial<Api.Updates & Api.UpdateShort>;
    return updates ?? [update ?? (input as Api.TypeUpdate)];
}

export function isStateful(update: Api.TypeUpdate | Api.TypeUpdates): boolean {
    const raw = (update instanceof Api.UpdateShort ? update.update : update) as Api.TypeUpdate;
    return (
        update instanceof Api.Updates ||
        update instanceof Api.UpdatesCombined ||
        update instanceof Api.UpdateShortMessage ||
        update instanceof Api.UpdateShortChatMessage ||
        update instanceof Api.UpdateShortSentMessage ||
        update instanceof Api.UpdatesTooLong ||
        isCommonPtsUpdate(raw) ||
        isChannelPtsUpdate(raw) ||
        hasQts(raw)
    );
}

export function isSequenced(update: Api.TypeUpdate): boolean {
    return isCommonPtsUpdate(update) || isChannelPtsUpdate(update) || hasQts(update) || update instanceof Api.UpdateChannelTooLong;
}

export function channelIdOf(update: Api.TypeUpdate): string | undefined {
    const fields = update as { channelId?: bigInt.BigInteger; message?: { peerId?: unknown } };
    if (fields.channelId) return fields.channelId.toString();
    const peer = fields.message?.peerId;
    return peer instanceof Api.PeerChannel ? peer.channelId.toString() : undefined;
}

export function peerIdOf(update: unknown): string | undefined {
    const fields = (update ?? {}) as {
        peer?: Api.TypePeer | Api.TypeDialogPeer | Api.TypeNotifyPeer;
        message?: { peerId?: Api.TypePeer };
        channelId?: bigInt.BigInteger;
        chatId?: bigInt.BigInteger;
        userId?: bigInt.BigInteger;
    };
    if (fields.peer instanceof Api.DialogPeerCommunity || fields.peer instanceof Api.NotifyCommunity) {
        return utils.getPeerId(new Api.PeerChannel({ channelId: fields.peer.communityId }));
    }
    const peer =
        fields.message?.peerId ??
        (fields.peer instanceof Api.DialogPeer || fields.peer instanceof Api.NotifyPeer ? fields.peer.peer : undefined) ??
        (fields.peer instanceof Api.PeerUser || fields.peer instanceof Api.PeerChat || fields.peer instanceof Api.PeerChannel
            ? fields.peer
            : undefined);
    if (peer) return utils.getPeerId(peer);
    if (fields.channelId) return utils.getPeerId(new Api.PeerChannel({ channelId: fields.channelId }));
    if (fields.chatId) return utils.getPeerId(new Api.PeerChat({ chatId: fields.chatId }));
    if (fields.userId) return utils.getPeerId(new Api.PeerUser({ userId: fields.userId }));
    return undefined;
}

export function innerRequest(request: any): any {
    let current = request;
    while (current.query?.classType === "request") current = current.query;
    return current;
}

export function requestChannelId(request: unknown): string | undefined {
    const { peer, channel, parentPeer, className } = innerRequest(request);
    const owner = className === "messages.DeleteSavedHistory" ? parentPeer : peer ?? channel;
    const isChannel =
        owner instanceof Api.InputPeerChannel ||
        owner instanceof Api.InputChannel ||
        owner instanceof Api.InputPeerChannelFromMessage ||
        owner instanceof Api.InputChannelFromMessage;
    return isChannel ? owner.channelId.toString() : undefined;
}

export function collectEntities(users: Api.TypeUser[], chats: Api.TypeChat[]): EntityMap {
    const entities: EntityMap = new Map();
    for (const entity of [...users, ...chats]) {
        try {
            entities.set(utils.getPeerId(entity), entity);
        } catch {}
    }
    return entities;
}

type ShortMessage = Api.UpdateShortMessage | Api.UpdateShortChatMessage;

export function senderOfShort(update: ShortMessage): bigInt.BigInteger {
    return update instanceof Api.UpdateShortMessage ? update.userId : update.fromId;
}

export function messageOfShort(update: ShortMessage, selfId?: bigInt.BigInteger): Api.Message {
    const isPrivate = update instanceof Api.UpdateShortMessage;
    return new Api.Message({
        out: update.out,
        mentioned: update.mentioned,
        mediaUnread: update.mediaUnread,
        silent: update.silent,
        id: update.id,
        peerId: isPrivate ? new Api.PeerUser({ userId: update.userId }) : new Api.PeerChat({ chatId: update.chatId }),
        fromId: new Api.PeerUser({ userId: update.out ? selfId! : senderOfShort(update) }),
        message: update.message,
        date: update.date,
        fwdFrom: update.fwdFrom,
        viaBotId: update.viaBotId,
        replyTo: update.replyTo,
        entities: update.entities,
        ttlPeriod: update.ttlPeriod,
    });
}

export function isMessage(message: Api.TypeMessage): message is Api.Message | Api.MessageService {
    return message instanceof Api.Message || message instanceof Api.MessageService;
}

export function newMessageIdOf(update: unknown): number | undefined {
    if (update instanceof Api.UpdateShortSentMessage) return update.id;
    const isNew = update instanceof Api.UpdateNewMessage || update instanceof Api.UpdateNewChannelMessage;
    return isNew ? update.message.id : undefined;
}

export const ANSWER_DEADLINE_MS = 120_000;

export function nextRetryDelaySeconds(previous: number): number {
    if (!previous) return 1;
    if (previous >= 32) return 60 + Math.random() * 20;
    return previous * 2;
}
