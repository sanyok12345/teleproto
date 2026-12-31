import type { StoredUpdateState } from "../../../sessions/Session";
import type { UpdateState } from "./AccountBox";
import type { ChannelBox } from "./ChannelBox";

export function storedStateOf(state: UpdateState, boxes: ReadonlyMap<string, ChannelBox>): StoredUpdateState {
    const channels: Record<string, number> = {};
    const channelMessageIds: Record<string, number> = {};
    const pendingChannels: string[] = [];
    let { date } = state;
    for (const [channelId, { pts, lookBack, lastMessageId, isRecovering }] of boxes) {
        if (lookBack) date = Math.min(date, lookBack.since);
        else if (pts !== undefined) channels[channelId] = pts;
        if (lastMessageId !== undefined) channelMessageIds[channelId] = lastMessageId;
        if (isRecovering) pendingChannels.push(channelId);
    }
    return { ...state, date, channels, channelMessageIds, ...(pendingChannels.length && { pendingChannels }) };
}
