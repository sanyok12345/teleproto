import { isMessage } from "../../../messages/messageIds";
import { Api } from "../../../tl";

const MAX_UPDATES = 90;

export interface LiveStart {
    pts: number;
    messageId: number;
}

function messageIdsOf(updates: Api.TypeUpdate[]): number[] {
    return updates.flatMap((update) => (update instanceof Api.UpdateNewChannelMessage ? update.message.id : []));
}

export class LookBack {
    private firstPts = 1;
    private metAtPts = Infinity;

    constructor(readonly since: number) {}

    startBefore(pts: number): number {
        this.metAtPts = pts;
        this.firstPts = Math.max(1, pts - MAX_UPDATES);
        return this.firstPts;
    }

    newOnes(updates: Api.TypeUpdate[], joinedAt: number, live: LiveStart, lastMessageId = 0): Api.TypeUpdate[] {
        const since = Math.max(this.since, joinedAt);
        const isNewMessage = (message: Api.TypeMessage) =>
            isMessage(message) && message.date >= since && message.id > lastMessageId && message.id < live.messageId;
        const isNewChange = ({ pts = 0, message }: { pts?: number; message?: { editDate?: number } }) =>
            pts <= live.pts && (pts > this.metAtPts || (message?.editDate ?? 0) >= since);
        return updates.filter((update) =>
            update instanceof Api.UpdateNewChannelMessage ? isNewMessage(update.message) : isNewChange(update as { pts?: number })
        );
    }

    lossBefore(newOnes: Api.TypeUpdate[], updates: Api.TypeUpdate[], requestPts: number): { topMessageId: number; recovered: number } | undefined {
        const ids = messageIdsOf(newOnes);
        const isOldestNew = ids.length > 0 && ids[0] === messageIdsOf(updates)[0];
        const mayLackOlder = isOldestNew && requestPts === this.firstPts && requestPts > 1;
        return mayLackOlder ? { topMessageId: ids[ids.length - 1], recovered: ids.length } : undefined;
    }
}
