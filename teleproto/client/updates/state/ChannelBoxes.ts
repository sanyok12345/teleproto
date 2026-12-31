import bigInt = require("big-integer");
import type { StoredUpdateState } from "../../../sessions/Session";
import { Api } from "../../../tl";
import type { BoxLog } from "./AccountBox";
import { ChannelBox, type ChannelOutcome } from "./ChannelBox";
import { ChannelDeadlines } from "./ChannelDeadlines";
import { describeChannelGap, readChannelGap, type ChannelBackfill, type ChannelGap } from "./channelDifference";
import { Outbox } from "./Outbox";
import type { ReceivedUpdate, UpdateEnvelope } from "./UpdateEnvelope";

export class ChannelBoxes {
    protected readonly boxes = new Map<string, ChannelBox>();
    protected readonly deadlines = new ChannelDeadlines();
    protected readonly outbox = new Outbox(this.boxes);

    constructor(
        protected readonly now: () => number,
        protected readonly log?: BoxLog
    ) {}

    channelPts(channelId: string): number | undefined {
        return this.boxes.get(channelId)?.pts;
    }

    lastMessageId(channelId: string): number | undefined {
        return this.boxes.get(channelId)?.lastMessageId;
    }

    isRecovering(channelId: string): boolean {
        return this.boxes.get(channelId)?.isRecovering === true;
    }

    hasChannelGap(channelId: string): boolean {
        return this.boxes.get(channelId)?.hasGap === true;
    }

    nextChannelAt(channelId: string): number | undefined {
        const box = this.boxes.get(channelId);
        return box?.pollAt ?? box?.notBefore;
    }

    seedChannel(channelId: string, pts?: number, topMessageId?: number): void {
        this.channel(channelId).start(pts, topMessageId);
    }

    startChannelAt(channelId: string, dialog: Api.Dialog): void {
        this.channel(channelId).startAt(dialog);
    }

    meetChannel(channelId: string, pts?: number, missedSince?: number): void {
        const box = this.channel(channelId);
        if (box.pts !== undefined) return;
        if (missedSince) this.recoverSince(box, missedSince);
        if (box.lookBack) box.start(pts);
    }

    offerToChannel(channelId: string, pts: number, count: number, item?: ReceivedUpdate): ReceivedUpdate[] {
        const box = this.channel(channelId);
        const applied = box.offer(pts, count, item, this.now());
        if (box.sequence.gapDeadline() !== undefined) this.deadlines.add(box);
        return applied;
    }

    announceChannel(channelId: string, pts?: number): void {
        const box = this.channel(channelId);
        box.announce(pts);
        if (box.hasDeadline) this.deadlines.add(box);
    }

    requestChannel(channelId: string, recovering: boolean): void {
        const box = this.channel(channelId);
        box.request(recovering);
        if (box.hasDeadline) this.deadlines.add(box);
    }

    postponeChannel(channelId: string, ms: number): void {
        this.channel(channelId).notBefore = this.now() + ms;
    }

    stopPolling(channelId: string): void {
        const box = this.boxes.get(channelId);
        if (box) box.pollAt = undefined;
    }

    resetChannel(channelId: string, pts: number): void {
        this.channel(channelId).reset(pts);
    }

    beginChannelDifference(channelId: string): number | undefined {
        return this.boxes.get(channelId)?.begin();
    }

    applyChannelDifference(
        channelId: string,
        requestPts: number,
        diff: Api.updates.TypeChannelDifference,
        backfill?: ChannelBackfill
    ): UpdateEnvelope[] {
        const box = this.boxes.get(channelId);
        if (!box) return [];
        if (diff instanceof Api.updates.ChannelDifference) return this.outbox.emit(box.apply(diff, requestPts));
        if (diff instanceof Api.updates.ChannelDifferenceTooLong) return this.skipGap(channelId, box, readChannelGap(diff, requestPts, box, backfill));
        box.moveTo(Math.max(diff.pts, requestPts));
        return [];
    }

    skipChannel(channelId: string, pts: number): UpdateEnvelope[] {
        const box = this.channel(channelId);
        const { pts: previousPts = 0, lastMessageId } = box;
        box.moveTo(pts);
        return this.outbox.emitGap({ channelId: bigInt(channelId), previousPts, pts: box.pts!, lastMessageId, recovered: 0, complete: false });
    }

    endChannelDifference(channelId: string, outcome: ChannelOutcome = {}): UpdateEnvelope[] {
        const box = this.boxes.get(channelId);
        if (!box) return [];
        this.deadlines.add(box);
        return this.outbox.emit(box.end(outcome, this.now()));
    }

    forgetChannel(channelId: string): UpdateEnvelope[] {
        const box = this.boxes.get(channelId);
        if (box?.stopLookingBack()) return this.endChannelDifference(channelId);
        const held = box?.undelivered ?? [];
        this.boxes.delete(channelId);
        this.deadlines.delete(channelId);
        return this.outbox.emit(held);
    }

    restore(stored: StoredUpdateState): void {
        for (const [channelId, pts] of Object.entries(stored.channels ?? {})) {
            if (Number.isSafeInteger(pts) && pts > 0) this.seedChannel(channelId, pts);
        }
        for (const [channelId, messageId] of Object.entries(stored.channelMessageIds ?? {})) {
            this.seedChannel(channelId, undefined, messageId);
        }
        for (const channelId of stored.pendingChannels ?? []) this.recoverSince(this.channel(channelId), stored.date);
    }

    suspend(): void {
        this.deadlines.clear();
        for (const box of this.boxes.values()) {
            box.suspend(this.now());
            if (box.hasDeadline) this.deadlines.add(box);
        }
    }

    reset(): void {
        this.boxes.clear();
        this.deadlines.clear();
        this.outbox.clear();
    }

    private skipGap(channelId: string, box: ChannelBox, { updates, peers, ...gap }: ChannelGap): UpdateEnvelope[] {
        this.log?.[gap.complete ? "info" : "warn"](describeChannelGap(channelId, updates.length, gap));
        const recovered = this.outbox.emit(updates.map((update) => ({ update, peers, missed: true, noDispatch: false })));
        box.moveTo(gap.pts, gap.topMessageId);
        return [...recovered, ...this.outbox.emitGap({ ...gap, channelId: bigInt(channelId), recovered: recovered.length }, peers)];
    }

    private recoverSince(box: ChannelBox, date: number): void {
        box.lookBackTo(date);
        this.requestChannel(box.channelId, true);
    }

    private channel(channelId: string): ChannelBox {
        let box = this.boxes.get(channelId);
        if (!box) this.boxes.set(channelId, (box = new ChannelBox(channelId)));
        return box;
    }
}
