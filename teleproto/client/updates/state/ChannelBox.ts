import bigInt = require("big-integer");
import { isMessage } from "../../../messages/messageIds";
import { collectEntities } from "../../../peers/entityMap";
import { Api } from "../../../tl";
import { joinDateOf, updatesOfChannelDifference } from "./channelDifference";
import { earliest } from "./deadlines";
import { firstMessageId, ownMessageIds } from "./difference";
import { LookBack, type LiveStart } from "./LookBack";
import { PtsSequence } from "./PtsSequence";
import { UpdateGap } from "./UpdateGap";
import type { ReceivedUpdate } from "./UpdateEnvelope";
import type { PtsUpdate } from "./updateKinds";

export interface ChannelOutcome {
    retryInMs?: number;
    pollInMs?: number;
}

export class ChannelBox {
    readonly sequence = new PtsSequence<ReceivedUpdate>(0);
    lastMessageId?: number;
    lookBack?: LookBack;
    isRecovering = false;
    notBefore?: number;
    pollAt?: number;
    private announcedPts?: number;
    private isUnheard = false;
    private isWanted = false;
    private isClaimed = false;

    constructor(readonly channelId: string) {}

    get pts(): number | undefined {
        return this.sequence.pts;
    }

    get hasGap(): boolean {
        return this.sequence.pendingCount > 0;
    }

    get undelivered(): ReceivedUpdate[] {
        const { pts = 0, sequence } = this;
        return sequence.held.filter(({ update }) => update instanceof Api.UpdateNewChannelMessage || (update as PtsUpdate).pts > pts);
    }

    get liveStart(): LiveStart {
        if (!this.lookBack) return { pts: Infinity, messageId: Infinity };
        const { held, heldSince } = this.sequence;
        return { pts: heldSince, messageId: firstMessageId(held) };
    }

    get deadline(): number {
        if (this.isClaimed) return Infinity;
        const at = this.isWanted ? 0 : earliest(this.sequence.gapDeadline(), this.pollAt);
        return Math.max(at, this.notBefore ?? 0);
    }

    get hasDeadline(): boolean {
        return this.deadline < Infinity;
    }

    start(pts?: number, messageId?: number): void {
        if (pts && this.pts === undefined) this.sequence.set(this.lookBack?.startBefore(pts) ?? pts);
        if (messageId && !this.lookBack) this.lastMessageId ??= messageId;
    }

    startAt({ pts, topMessage }: Api.Dialog): void {
        this.isUnheard = true;
        this.start(pts, topMessage);
    }

    offer(pts: number, count: number, item: ReceivedUpdate | undefined, now: number): ReceivedUpdate[] {
        const wasOnItsWay = this.isUnheard && !this.sequence.busy && pts - count < this.pts!;
        if (wasOnItsWay) this.sequence.set(pts - count);
        this.isUnheard = false;
        return this.sequence.offer(pts, count, item, now);
    }

    saw(message: Api.TypeMessage): void {
        if (isMessage(message)) this.lastMessageId = Math.max(this.lastMessageId ?? 0, message.id);
    }

    moveTo(pts: number, messageId?: number): void {
        const { pts: livePts } = this.liveStart;
        this.sequence.set(Math.min(pts, livePts));
        if (pts >= livePts) this.lookBack = undefined;
        else if (messageId) this.lastMessageId = Math.max(this.lastMessageId ?? 0, messageId);
    }

    reset(pts: number): void {
        if (!this.lookBack) this.sequence.clear();
        this.moveTo(pts);
    }

    lookBackTo(date: number): void {
        if (date > 0 && this.pts === undefined) this.lookBack ??= new LookBack(date);
    }

    stopLookingBack(): boolean {
        if (!this.lookBack || !this.hasGap) return false;
        this.moveTo(this.sequence.heldSince);
        return true;
    }

    request(isRecovering: boolean): void {
        if (isRecovering) this.isRecovering = true;
        if (this.isClaimed) return;
        this.isWanted = true;
        this.notBefore = undefined;
    }

    announce(pts?: number): void {
        if (pts && this.pts !== undefined && pts <= this.pts) return;
        this.announcedPts = this.isClaimed ? pts ?? Infinity : undefined;
        if (this.isWanted) this.isRecovering = true;
        else this.request(true);
    }

    claim(now: number): void {
        if (earliest(this.sequence.gapDeadline()) <= now) this.isRecovering = true;
        this.isClaimed = true;
        this.notBefore = this.pollAt = undefined;
    }

    begin(): number {
        if (!this.sequence.busy) this.sequence.begin();
        this.isWanted = false;
        return this.pts ?? 0;
    }

    apply(diff: Api.updates.ChannelDifference, requestPts: number): ReceivedUpdate[] {
        const { channelId, lookBack, liveStart, lastMessageId, isRecovering: missed } = this;
        const peers = collectEntities(diff.users, diff.chats);
        const updates = updatesOfChannelDifference(diff, ownMessageIds(this.sequence.held));
        const newOnes = lookBack?.newOnes(updates, joinDateOf(channelId, diff.chats), liveStart, lastMessageId) ?? updates;
        this.moveTo(Math.max(diff.pts, diff.final ? requestPts : requestPts + 1));
        const items: ReceivedUpdate[] = newOnes.map((update) => ({ update, peers, missed, noDispatch: false }));
        const loss = lookBack?.lossBefore(newOnes, updates, requestPts);
        if (loss) {
            const gap = new UpdateGap({ channelId: bigInt(channelId), previousPts: requestPts, pts: this.pts!, complete: false, ...loss });
            items.push({ update: gap, peers, missed: false, noDispatch: false });
        }
        return items;
    }

    end({ retryInMs, pollInMs }: ChannelOutcome, now: number): ReceivedUpdate[] {
        this.isClaimed = false;
        if (retryInMs === undefined) {
            this.isWanted = this.isRecovering = (this.announcedPts ?? 0) > (this.pts ?? 0);
            this.announcedPts = this.notBefore = undefined;
        } else {
            this.isWanted = true;
            this.notBefore = now + retryInMs;
        }
        this.pollAt = pollInMs === undefined ? undefined : now + pollInMs;
        const updates = this.sequence.end(now);
        if (retryInMs === undefined && !this.hasGap) this.lookBack = undefined;
        return updates;
    }

    suspend(now: number): void {
        this.sequence.clear();
        this.sequence.end(now);
        this.isWanted = this.isRecovering;
        this.isClaimed = false;
        this.notBefore = this.pollAt = undefined;
    }
}
