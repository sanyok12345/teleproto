import { Api } from "../../../tl";

export type PtsUpdate = Api.TypeUpdate & { pts: number; ptsCount: number };

type Kind = (Api.TypeUpdate | Api.TypeUpdates)["className"];

const COMMON_PTS_UPDATES = new Set<Kind>([
    "UpdateShortMessage",
    "UpdateShortChatMessage",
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

const CHANNEL_PTS_UPDATES = new Set<Kind>([
    "UpdateNewChannelMessage",
    "UpdateEditChannelMessage",
    "UpdateDeleteChannelMessages",
    "UpdateChannelWebPage",
    "UpdatePinnedChannelMessages",
]);

const STATEFUL_CONTAINERS = new Set<Kind>(["Updates", "UpdatesCombined", "UpdateShortSentMessage", "UpdatesTooLong"]);

function isOfChannel({ peer }: Api.UpdateDeleteMessagesUpTo): boolean {
    return peer.className === "PeerChannel";
}

export function isCommonPtsUpdate(update: Api.TypeUpdate): update is PtsUpdate {
    if (update.className === "UpdateDeleteMessagesUpTo") return !isOfChannel(update);
    return COMMON_PTS_UPDATES.has(update.className) || (update.className === "UpdateFolderPeers" && update.pts > 0);
}

export function isChannelPtsUpdate(update: Api.TypeUpdate): update is PtsUpdate {
    if (update.className === "UpdateDeleteMessagesUpTo") return isOfChannel(update);
    return CHANNEL_PTS_UPDATES.has(update.className);
}

export function hasQts(update: Api.TypeUpdate): update is Api.TypeUpdate & { qts: number } {
    const { qts } = update as { qts?: unknown };
    return typeof qts === "number" && qts > 0;
}

export function isSequenced(update: Api.TypeUpdate): boolean {
    return isCommonPtsUpdate(update) || isChannelPtsUpdate(update) || hasQts(update) || update instanceof Api.UpdateChannelTooLong;
}

export function isStateful(update: Api.TypeUpdate | Api.TypeUpdates): boolean {
    const inner = (update instanceof Api.UpdateShort ? update.update : update) as Api.TypeUpdate;
    return STATEFUL_CONTAINERS.has(update.className) || isCommonPtsUpdate(inner) || isChannelPtsUpdate(inner) || hasQts(inner);
}

export function updatesOf(input: Api.TypeUpdate | Api.TypeUpdates): Api.TypeUpdate[] {
    const { updates, update } = input as Partial<Api.Updates & Api.UpdateShort>;
    return updates ?? [update ?? (input as Api.TypeUpdate)];
}
