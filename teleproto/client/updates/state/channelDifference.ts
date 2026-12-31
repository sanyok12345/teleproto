import { isMessage } from "../../../messages/messageIds";
import { collectEntities, type EntityMap } from "../../../peers/entityMap";
import { Api } from "../../../tl";
import type { ChannelBox } from "./ChannelBox";
import { ownMessageIds, type OwnMessageIds } from "./difference";
import type { UpdateGapInit } from "./UpdateGap";

type ChannelMessage = Api.Message | Api.MessageService;

export interface ChannelBackfill {
    messages: Api.TypeMessage[];
    users: Api.TypeUser[];
    chats: Api.TypeChat[];
    complete: boolean;
}

type GapPosition = Omit<UpdateGapInit, "channelId" | "recovered">;

export interface ChannelGap extends GapPosition {
    updates: Api.TypeUpdate[];
    peers: EntityMap;
}

export function joinDateOf(channelId: string, chats: Api.TypeChat[]): number {
    const channel = chats.find((chat) => chat instanceof Api.Channel && chat.id.toString() === channelId);
    return (channel as Api.Channel | undefined)?.date ?? 0;
}

function newMessageUpdates(messages: ChannelMessage[]): Api.TypeUpdate[] {
    const ordered = messages.sort((a, b) => a.id - b.id);
    return ordered.map((message) => new Api.UpdateNewChannelMessage({ message, pts: 0, ptsCount: 0 }));
}

export function updatesOfChannelDifference(diff: Api.updates.ChannelDifference, own: OwnMessageIds): Api.TypeUpdate[] {
    const messages = diff.newMessages.filter(isMessage).filter(({ id }) => !own.has(id));
    return [...newMessageUpdates(messages), ...diff.otherUpdates];
}

function hasEveryMessage(messages: ChannelMessage[], after: number, top: number): boolean {
    return top <= after || messages.filter(({ id }) => id > after && id <= top).length === top - after;
}

export function readChannelGap(
    diff: Api.updates.ChannelDifferenceTooLong,
    previousPts: number,
    { channelId, lastMessageId, lookBack, liveStart, sequence }: ChannelBox,
    backfill?: ChannelBackfill
): ChannelGap {
    const { messages = [], users = [], chats = [] } = backfill ?? {};
    const dialog = diff.dialog instanceof Api.Dialog ? diff.dialog : undefined;
    const topMessageId = dialog?.topMessage;
    const own = ownMessageIds(sequence.held);
    const since = lookBack && Math.max(lookBack.since, joinDateOf(channelId, diff.chats));
    const isMissed = ({ id, date }: ChannelMessage) => {
        if (id >= liveStart.messageId) return false;
        if (lastMessageId !== undefined) return id > lastMessageId;
        return since === undefined ? id === topMessageId : date >= since;
    };
    const missed = [...messages, ...diff.messages].filter(isMessage).filter((message) => !own.has(message.id) && isMissed(message));
    const unique = [...new Map(missed.map((message) => [message.id, message])).values()];
    const isKnownRange = lastMessageId !== undefined && topMessageId !== undefined;
    return {
        updates: newMessageUpdates(unique),
        peers: collectEntities([...diff.users, ...users], [...diff.chats, ...chats]),
        previousPts,
        pts: Math.min(Math.max(dialog?.pts ?? 0, previousPts + 1), liveStart.pts),
        lastMessageId,
        topMessageId,
        complete: backfill?.complete ?? (isKnownRange && hasEveryMessage(unique, lastMessageId, topMessageId)),
    };
}

export function describeChannelGap(channelId: string, count: number, { pts, lastMessageId, topMessageId, complete }: GapPosition): string {
    const summary = `Channel ${channelId} difference is too long, delivering ${count} recent messages and skipping to pts ${pts}`;
    if (complete || lastMessageId === undefined || topMessageId === undefined) return summary;
    return `${summary}, some messages from ${lastMessageId + 1} to ${topMessageId} may be lost`;
}
