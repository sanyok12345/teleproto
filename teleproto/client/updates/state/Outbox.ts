import { isMessage, isPosted } from "../../../messages/messageIds";
import type { EntityMap } from "../../../peers/entityMap";
import { getPeerId } from "../../../peers/peerIds";
import { Api } from "../../../tl";
import type { ChannelBox } from "./ChannelBox";
import { channelIdOf } from "./channelIds";
import { UpdateGap, type UpdateGapInit } from "./UpdateGap";
import type { DeliveredUpdate, ReceivedUpdate, UpdateEnvelope } from "./UpdateEnvelope";

const MAX_REMEMBERED = 1000;

function keyOf(message: Api.TypeMessage): string | undefined {
    if (!isMessage(message) || !isPosted(message) || message.peerId === undefined) return undefined;
    try {
        return `${getPeerId(message.peerId)}:${message.id}`;
    } catch {
        return undefined;
    }
}

export class Outbox {
    private readonly remembered = new Set<string>();
    private readonly order: string[] = [];

    constructor(private readonly channels: ReadonlyMap<string, ChannelBox>) {}

    emit(updates: ReceivedUpdate[]): UpdateEnvelope[] {
        const envelopes: UpdateEnvelope[] = [];
        for (const { update, peers, missed, noDispatch } of updates) {
            if (update instanceof Api.UpdateNewChannelMessage) this.noteLastMessage(update);
            if (!this.isRepeated(update) && !noDispatch) envelopes.push({ update, peers, missed });
        }
        return envelopes;
    }

    emitGap(gap: UpdateGapInit, peers: EntityMap = new Map()): UpdateEnvelope[] {
        return [{ update: new UpdateGap(gap), peers, missed: false }];
    }

    remember(message: Api.TypeMessage): boolean {
        const key = keyOf(message);
        if (!key) return false;
        if (this.remembered.has(key)) return true;
        this.remembered.add(key);
        this.order.push(key);
        if (this.order.length > MAX_REMEMBERED) this.remembered.delete(this.order.shift()!);
        return false;
    }

    clear(): void {
        this.remembered.clear();
        this.order.length = 0;
    }

    private isRepeated(update: DeliveredUpdate): boolean {
        const isNewMessage = update instanceof Api.UpdateNewMessage || update instanceof Api.UpdateNewChannelMessage;
        return isNewMessage && this.remember(update.message);
    }

    private noteLastMessage(update: Api.UpdateNewChannelMessage): void {
        const channelId = channelIdOf(update);
        if (channelId) this.channels.get(channelId)?.saw(update.message);
    }
}
