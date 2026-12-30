import bigInt = require("big-integer");
import { Api } from "../../tl";
import * as utils from "../../Utils";
import type { StoredUpdateState } from "../../sessions/Abstract";
import { PtsSequence } from "./PtsSequence";
import { UpdateGap } from "./UpdateGap";
import {
    channelIdOf,
    collectEntities,
    hasCommonPts,
    hasQts,
    isChannelPtsUpdate,
    isCommonPtsUpdate,
    isMessage,
    isSequenced,
    isStateful,
    newMessageIdOf,
    requestChannelId,
    updatesOf,
    type DeliveredUpdate,
    type EntityMap,
    type PtsUpdate,
    type UpdateEnvelope,
} from "./updateKinds";

const GAP_WAIT_MS = 700;
const SINGLE_GAP_WAIT_MS = 50;
const GAP_TIMEOUT_UPDATE_COUNT = 20;
const MAX_PENDING_SEQ = 20_000;
const MAX_EARLY = 20_000;
const RECENT_MESSAGE_BUFFER_SIZE = 1000;

export interface UpdateState {
    pts: number;
    qts: number;
    date: number;
    seq: number;
}

export interface UpdateOrigin {
    noDispatch?: boolean;
    request?: unknown;
}

export interface DifferenceRequest {
    pts: number;
    qts: number;
    date: number;
}

export interface DifferenceResult {
    updates: UpdateEnvelope[];
    next?: DifferenceRequest;
}

export interface ChannelBackfill {
    messages: Api.TypeMessage[];
    users: Api.TypeUser[];
    chats: Api.TypeChat[];
    complete: boolean;
}

export interface ChannelOutcome {
    retryInMs?: number;
    pollInMs?: number;
}

export interface BoxWork {
    difference?: DifferenceRequest;
    repair?: number;
    channels: string[];
}

export interface BoxLog {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
}

export interface MessageBoxOptions {
    now?: () => number;
    log?: BoxLog;
}

interface Item extends UpdateEnvelope {
    noDispatch: boolean;
}

interface ChannelBox {
    sequence: PtsSequence<Item>;
    lastMessageId?: number;
    announcedPts?: number;
    recovering: boolean;
    wanted: boolean;
    claimed: boolean;
    notBefore?: number;
    pollAt?: number;
}

interface PendingSeq {
    seqStart: number;
    seq: number;
    date: number;
    receivedAt: number;
    updates: Api.TypeUpdate[];
    peers: EntityMap;
    origin: UpdateOrigin;
}

export class MessageBox {
    private known = false;
    private date = 0;
    private seq = 0;
    private pts = new PtsSequence<Item>(GAP_WAIT_MS, SINGLE_GAP_WAIT_MS);
    private qts = new PtsSequence<Item>(GAP_WAIT_MS);
    private readonly channels = new Map<string, ChannelBox>();
    private readonly active = new Set<string>();
    private readonly pendingSeq: PendingSeq[] = [];
    private readonly early: [Api.TypeUpdates | Api.TypeUpdate, UpdateOrigin][] = [];
    private readonly recent = new Set<string>();
    private readonly recentOrder: string[] = [];
    private wantDifference = false;
    private differenceNotBefore = 0;
    private fetchingDifference = false;
    private needsState = false;
    private readonly now: () => number;
    private readonly log?: BoxLog;

    constructor(options: MessageBoxOptions = {}) {
        this.now = options.now ?? Date.now;
        this.log = options.log;
    }

    get state(): UpdateState | undefined {
        if (!this.known) return undefined;
        return { pts: this.pts.pts ?? 0, qts: this.qts.pts ?? 0, date: this.date, seq: this.seq };
    }

    get stateRequired(): boolean {
        return this.needsState && !this.known;
    }

    get differenceRunning(): boolean {
        return this.fetchingDifference;
    }

    get hasGap(): boolean {
        return this.pts.pendingCount + this.qts.pendingCount + this.pendingSeq.length > 0;
    }

    setState(state: UpdateState): UpdateEnvelope[] {
        this.known = true;
        this.needsState = false;
        this.pts.clear();
        this.qts.clear();
        const early = this.early.splice(0);
        const held = early.flatMap(([input]) => updatesOf(input));
        this.pts.set(held.filter(hasCommonPts).reduce((first, { pts, ptsCount }) => Math.min(first, pts - ptsCount), state.pts));
        this.qts.set(held.filter(hasQts).reduce((first, { qts }) => Math.min(first, qts - 1), state.qts));
        this.date = state.date;
        this.seq = state.seq;
        const updates = this.emit(early.flatMap(([input, origin]) => this.route(input, origin)));
        if (this.pts.pts! < state.pts || this.qts.pts! < state.qts) this.requestDifference();
        return updates;
    }

    restore(stored: StoredUpdateState): void {
        for (const [channelId, pts] of Object.entries(stored.channels ?? {})) {
            if (!Number.isSafeInteger(pts) || pts <= 0) continue;
            const box = this.channel(channelId);
            if (box.sequence.pts === undefined) box.sequence.set(pts);
        }
        for (const [channelId, messageId] of Object.entries(stored.channelMessageIds ?? {})) {
            const box = this.channel(channelId);
            box.lastMessageId ??= messageId;
        }
        for (const channelId of stored.pendingChannels ?? []) this.requestChannel(channelId, true);
    }

    snapshot(): StoredUpdateState | undefined {
        const state = this.state;
        if (!state) return undefined;
        const channels: Record<string, number> = {};
        const channelMessageIds: Record<string, number> = {};
        const pendingChannels: string[] = [];
        for (const [channelId, box] of this.channels) {
            if (box.sequence.pts !== undefined) channels[channelId] = box.sequence.pts;
            if (box.lastMessageId !== undefined) channelMessageIds[channelId] = box.lastMessageId;
            if (box.recovering) pendingChannels.push(channelId);
        }
        return { ...state, channels, channelMessageIds, ...(pendingChannels.length && { pendingChannels }) };
    }

    dropState(): void {
        this.known = false;
        this.needsState = true;
        this.fetchingDifference = this.wantDifference = false;
        this.differenceNotBefore = 0;
        this.pendingSeq.length = 0;
        this.pts = new PtsSequence<Item>(GAP_WAIT_MS, SINGLE_GAP_WAIT_MS);
        this.qts = new PtsSequence<Item>(GAP_WAIT_MS);
    }

    suspend(): void {
        const now = this.now();
        this.early.length = 0;
        this.pendingSeq.length = 0;
        this.fetchingDifference = this.wantDifference = this.needsState = false;
        this.differenceNotBefore = 0;
        for (const sequence of [this.pts, this.qts]) {
            sequence.clear();
            sequence.end(now);
        }
        this.active.clear();
        for (const [channelId, box] of this.channels) {
            box.sequence.clear();
            box.sequence.end(now);
            box.wanted = box.recovering;
            box.claimed = false;
            box.notBefore = box.pollAt = undefined;
            if (box.wanted) this.active.add(channelId);
        }
    }

    reset(): void {
        this.suspend();
        this.dropState();
        this.needsState = false;
        this.date = this.seq = 0;
        this.channels.clear();
        this.active.clear();
        this.recent.clear();
        this.recentOrder.length = 0;
    }

    process(input: Api.TypeUpdates | Api.TypeUpdate, origin: UpdateOrigin = {}): UpdateEnvelope[] {
        if (!this.known) {
            if (input instanceof Api.UpdatesTooLong) return [];
            if (isStateful(input)) {
                this.early.push([input, origin]);
                if (this.early.length > MAX_EARLY) this.early.splice(0, MAX_EARLY / 2);
                this.needsState = true;
                return [];
            }
        }
        return this.emit(this.route(input, origin));
    }

    applyAffected(pts: number, count: number, channelId?: string): UpdateEnvelope[] {
        if (!this.known) return [];
        return this.emit(this.affected(pts, count, channelId));
    }

    filter(envelopes: UpdateEnvelope[]): UpdateEnvelope[] {
        return this.emit(envelopes.map((envelope) => ({ ...envelope, noDispatch: false })));
    }

    requestDifference(): void {
        if (!this.known) {
            this.needsState = true;
            return;
        }
        if (this.fetchingDifference) return;
        this.wantDifference = true;
        this.differenceNotBefore = 0;
    }

    applyDifference(diff: Api.updates.TypeDifference): DifferenceResult {
        if (!this.fetchingDifference) return { updates: [] };
        if (diff instanceof Api.updates.DifferenceEmpty) {
            this.date = diff.date;
            this.seq = diff.seq;
            this.dropUnfillableSeq();
            return { updates: [] };
        }
        if (diff instanceof Api.updates.DifferenceTooLong) {
            this.log?.warn("updates.getDifference returned differenceTooLong, some updates are skipped");
            const previousPts = this.pts.pts ?? 0;
            this.pts.set(diff.pts);
            const gap = new UpdateGap({ previousPts, pts: diff.pts, recovered: 0, complete: false });
            return { updates: this.emitGap(gap), next: this.differenceRequest() };
        }
        const peers = collectEntities(diff.users, diff.chats);
        const missed = (update: Api.TypeUpdate): Item => ({ update, peers, missed: true, noDispatch: false });
        const others = diff.otherUpdates;
        const first = new Set<Api.TypeUpdate>(
            others.filter(
                (update) =>
                    update instanceof Api.UpdateMessageID ||
                    update instanceof Api.UpdateEncryption ||
                    update instanceof Api.UpdateFolderPeers,
            ),
        );
        const items = [...first].map(missed);
        const own = ownMessageIds(this.pts);
        for (const message of diff.newMessages.filter(isMessage)) {
            if (!own.has(message.id)) items.push(missed(new Api.UpdateNewMessage({ message, pts: 0, ptsCount: 0 })));
        }
        for (const message of diff.newEncryptedMessages) {
            items.push(missed(new Api.UpdateNewEncryptedMessage({ message, qts: 0 })));
        }
        const now = this.now();
        for (const update of others) {
            if (first.has(update)) continue;
            if (update instanceof Api.UpdateChannelTooLong) this.channelTooLong(update, true);
            else if (isChannelPtsUpdate(update)) items.push(...this.channelUpdate(update, missed(update), now));
            else items.push(missed(update));
        }
        const next = diff instanceof Api.updates.Difference ? diff.state : diff.intermediateState;
        const hasMoved = next.pts !== this.pts.pts || next.qts !== this.qts.pts || next.date !== this.date;
        this.pts.set(next.pts);
        this.qts.set(next.qts);
        this.date = next.date;
        this.seq = next.seq;
        return {
            updates: this.emit(items),
            next: diff instanceof Api.updates.DifferenceSlice && hasMoved ? this.differenceRequest() : undefined,
        };
    }

    skipTo({ pts, qts, date, seq }: UpdateState): UpdateEnvelope[] {
        const previousPts = this.pts.pts ?? 0;
        this.pts.set(pts);
        this.qts.set(qts);
        this.date = date;
        this.seq = seq;
        return this.emitGap(new UpdateGap({ previousPts, pts, recovered: 0, complete: false }));
    }

    private emitGap(update: UpdateGap, peers: EntityMap = new Map()): UpdateEnvelope[] {
        return this.emit([{ update, peers, missed: false, noDispatch: false }]);
    }

    endDifference(retryInMs?: number): UpdateEnvelope[] {
        if (!this.fetchingDifference) return [];
        this.fetchingDifference = false;
        const now = this.now();
        if (retryInMs !== undefined) {
            this.wantDifference = true;
            this.postponeDifference(retryInMs);
        }
        return this.emit([...this.pts.end(now), ...this.qts.end(now), ...this.drainSeq()]);
    }

    postponeDifference(ms: number): void {
        this.differenceNotBefore = this.now() + ms;
    }

    applyRepair(pts: number, diff: Api.updates.TypeDifference): UpdateEnvelope[] {
        if (!this.known || this.fetchingDifference || this.pts.pts !== pts) return [];
        if (!(diff instanceof Api.updates.Difference || diff instanceof Api.updates.DifferenceSlice)) return [];
        const updates: Api.TypeUpdate[] = [
            ...diff.newMessages
                .filter(isMessage)
                .map((message) => new Api.UpdateNewMessage({ message, pts: pts + 1, ptsCount: 1 })),
            ...diff.otherUpdates.filter(isCommonPtsUpdate),
        ];
        if (updates.length !== 1) return [];
        this.log?.debug(`Repaired a single pts gap at ${pts + 1}`);
        const item: Item = { update: updates[0], peers: collectEntities(diff.users, diff.chats), missed: true, noDispatch: false };
        return this.emit(this.pts.offer(pts + 1, 1, item, this.now()));
    }

    channelPts(channelId: string): number | undefined {
        return this.channels.get(channelId)?.sequence.pts;
    }

    lastMessageId(channelId: string): number | undefined {
        return this.channels.get(channelId)?.lastMessageId;
    }

    isRecovering(channelId: string): boolean {
        return this.channels.get(channelId)?.recovering === true;
    }

    nextChannelAt(channelId: string): number | undefined {
        const box = this.channels.get(channelId);
        return box?.pollAt ?? box?.notBefore;
    }

    seedChannel(channelId: string, pts?: number, topMessageId?: number): void {
        const box = this.channel(channelId);
        if (pts && box.sequence.pts === undefined) box.sequence.set(pts);
        if (topMessageId && box.lastMessageId === undefined) box.lastMessageId = topMessageId;
    }

    requestChannel(channelId: string, recovering: boolean): void {
        const box = this.channel(channelId);
        if (recovering) box.recovering = true;
        if (box.claimed) return;
        box.wanted = true;
        box.notBefore = undefined;
        this.active.add(channelId);
    }

    stopPolling(channelId: string): void {
        const box = this.channels.get(channelId);
        if (box) box.pollAt = undefined;
    }

    beginChannelDifference(channelId: string): number | undefined {
        const box = this.channels.get(channelId);
        if (!box) return undefined;
        if (!box.sequence.busy) box.sequence.begin();
        box.wanted = false;
        return box.sequence.pts ?? 0;
    }

    applyChannelDifference(
        channelId: string,
        requestPts: number,
        diff: Api.updates.TypeChannelDifference,
        backfill?: ChannelBackfill,
    ): UpdateEnvelope[] {
        const box = this.channels.get(channelId);
        if (!box) return [];
        if (diff instanceof Api.updates.ChannelDifferenceEmpty) {
            box.sequence.set(Math.max(diff.pts, requestPts));
            return [];
        }
        const peers = collectEntities(diff.users, diff.chats);
        const own = ownMessageIds(box.sequence);
        if (diff instanceof Api.updates.ChannelDifference) {
            const missed = box.recovering;
            const items: Item[] = diff.newMessages
                .filter(isMessage)
                .filter(({ id }) => !own.has(id))
                .sort((a, b) => a.id - b.id)
                .map((message) => ({
                    update: new Api.UpdateNewChannelMessage({ message, pts: 0, ptsCount: 0 }),
                    peers,
                    missed,
                    noDispatch: false,
                }));
            for (const update of diff.otherUpdates) items.push({ update, peers, missed, noDispatch: false });
            box.sequence.set(Math.max(diff.pts, diff.final ? requestPts : requestPts + 1));
            return this.emit(items);
        }
        const dialog = diff.dialog instanceof Api.Dialog ? diff.dialog : undefined;
        const next = dialog?.pts !== undefined && dialog.pts > requestPts ? dialog.pts : requestPts + 1;
        const seen = box.lastMessageId;
        const top = dialog?.topMessage;
        const fresh = (message: Api.TypeMessage): message is Api.Message | Api.MessageService =>
            isMessage(message) && !own.has(message.id) && (seen === undefined ? message.id === top : message.id > seen);
        const byId = new Map<number, Api.Message | Api.MessageService>();
        for (const message of [...(backfill?.messages ?? []), ...diff.messages]) {
            if (fresh(message)) byId.set(message.id, message);
        }
        const messages = [...byId.values()].sort((a, b) => a.id - b.id);
        const all = backfill ? collectEntities([...diff.users, ...backfill.users], [...diff.chats, ...backfill.chats]) : peers;
        const complete = backfill?.complete ?? covers(seen, top, messages);
        const summary = `Channel ${channelId} difference is too long, delivering ${messages.length} recent messages and skipping to pts ${next}`;
        if (complete) this.log?.info(summary);
        else if (seen === undefined || top === undefined) this.log?.warn(summary);
        else this.log?.warn(`${summary}, some messages from ${seen + 1} to ${top} may be lost`);
        const updates = this.emit(
            messages.map((message) => ({
                update: new Api.UpdateNewChannelMessage({ message, pts: 0, ptsCount: 0 }),
                peers: all,
                missed: true,
                noDispatch: false,
            })),
        );
        if (top) box.lastMessageId = Math.max(box.lastMessageId ?? 0, top);
        box.sequence.set(next);
        const gap = new UpdateGap({
            channelId: bigInt(channelId),
            previousPts: requestPts,
            pts: next,
            lastMessageId: seen,
            topMessageId: top,
            recovered: updates.length,
            complete,
        });
        return [...updates, ...this.emitGap(gap, all)];
    }

    skipChannel(channelId: string, pts: number): UpdateEnvelope[] {
        const { sequence, lastMessageId } = this.channel(channelId);
        const previousPts = sequence.pts ?? 0;
        sequence.set(pts);
        return this.emitGap(new UpdateGap({ channelId: bigInt(channelId), previousPts, pts, lastMessageId, recovered: 0, complete: false }));
    }

    endChannelDifference(channelId: string, outcome: ChannelOutcome = {}): UpdateEnvelope[] {
        const box = this.channels.get(channelId);
        if (!box) return [];
        const now = this.now();
        box.claimed = false;
        if (outcome.retryInMs !== undefined) {
            box.wanted = true;
            box.notBefore = now + outcome.retryInMs;
        } else {
            box.wanted = box.recovering = (box.announcedPts ?? 0) > (box.sequence.pts ?? 0);
            box.announcedPts = box.notBefore = undefined;
        }
        box.pollAt = outcome.pollInMs === undefined ? undefined : now + outcome.pollInMs;
        this.active.add(channelId);
        return this.emit(box.sequence.end(now));
    }

    hasChannelGap(channelId: string): boolean {
        return !!this.channels.get(channelId)?.sequence.pendingCount;
    }

    postponeChannel(channelId: string, ms: number): void {
        this.channel(channelId).notBefore = this.now() + ms;
    }

    resetChannel(channelId: string, pts: number): void {
        const box = this.channel(channelId);
        box.sequence.clear();
        box.sequence.set(pts);
    }

    forgetChannel(channelId: string): UpdateEnvelope[] {
        const held = this.channels.get(channelId)?.sequence.held ?? [];
        this.channels.delete(channelId);
        this.active.delete(channelId);
        return this.emit(held);
    }

    takeDue(): BoxWork {
        const now = this.now();
        const work: BoxWork = { channels: [] };
        const common = this.commonAt();
        if (common !== undefined && common <= now) {
            if (!this.wantDifference) this.log?.debug("Update gap was not filled in time, fetching difference");
            work.difference = this.beginDifference();
        } else {
            const repair = this.repairAt();
            if (repair !== undefined && repair <= now) work.repair = this.pts.takeRepair();
        }
        for (const channelId of [...this.active]) {
            const box = this.channels.get(channelId);
            const at = box && this.channelAt(box);
            if (!box || at === undefined) {
                this.active.delete(channelId);
                continue;
            }
            if (at > now) continue;
            const gap = box.sequence.gapDeadline();
            if (gap !== undefined && gap <= now) box.recovering = true;
            box.claimed = true;
            box.notBefore = box.pollAt = undefined;
            this.active.delete(channelId);
            work.channels.push(channelId);
        }
        return work;
    }

    nextDeadline(): number | undefined {
        let next = Infinity;
        const common = this.commonAt();
        if (common !== undefined) next = Math.min(next, common);
        const repair = this.repairAt();
        if (repair !== undefined) next = Math.min(next, repair);
        for (const channelId of this.active) {
            const box = this.channels.get(channelId);
            const at = box && this.channelAt(box);
            if (at !== undefined) next = Math.min(next, at);
        }
        return next === Infinity ? undefined : next;
    }

    private route(input: Api.TypeUpdates | Api.TypeUpdate, origin: UpdateOrigin): Item[] {
        if (input instanceof Api.Updates || input instanceof Api.UpdatesCombined) return this.container(input, origin);
        if (input instanceof Api.UpdateShort) return this.feed(input.update, new Map(), origin);
        if (input instanceof Api.UpdateShortMessage || input instanceof Api.UpdateShortChatMessage) {
            const item = this.item(input as unknown as Api.TypeUpdate, new Map(), origin);
            if (!this.known) return [item];
            return this.pts.offer(input.pts, input.ptsCount, item, this.now());
        }
        if (input instanceof Api.UpdateShortSentMessage) {
            if (!this.known) return [];
            if (origin.request === undefined) {
                this.log?.warn("updateShortSentMessage arrived outside of a request result, fetching difference");
                this.requestDifference();
                return [];
            }
            const item = this.item(input as unknown as Api.TypeUpdate, new Map(), { noDispatch: true });
            return this.affected(input.pts, input.ptsCount, requestChannelId(origin.request), item);
        }
        if (input instanceof Api.UpdatesTooLong) {
            this.log?.info("Received updatesTooLong, fetching difference");
            this.requestDifference();
            return [];
        }
        return this.feed(input as Api.TypeUpdate, new Map(), origin);
    }

    private container(update: Api.Updates | Api.UpdatesCombined, origin: UpdateOrigin): Item[] {
        const seqStart = update instanceof Api.UpdatesCombined ? update.seqStart : update.seq;
        if (seqStart < 0 || update.seq < 0 || (update.seq !== 0 && update.seq < seqStart)) {
            this.log?.warn(`Invalid seq ${seqStart}..${update.seq}, fetching difference`);
            this.requestDifference();
            return [];
        }
        const peers = collectEntities(update.users, update.chats);
        const items: Item[] = [];
        const ordered: Api.TypeUpdate[] = [];
        for (const inner of update.updates) {
            if (isSequenced(inner)) items.push(...this.feed(inner, peers, origin));
            else ordered.push(inner);
        }
        items.push(
            ...this.applySeq({ seqStart, seq: update.seq, date: update.date, receivedAt: this.now(), updates: ordered, peers, origin }),
            ...this.drainSeq(),
        );
        return items;
    }

    private feed(update: Api.TypeUpdate, peers: EntityMap, origin: UpdateOrigin): Item[] {
        if (update instanceof Api.UpdatePtsChanged) return [];
        const item = this.item(update, peers, origin);
        if (!this.known) return [item];
        if (update instanceof Api.UpdateChannelTooLong) {
            this.channelTooLong(update, false);
            return [];
        }
        const now = this.now();
        if (isCommonPtsUpdate(update)) return this.pts.offer(update.pts, update.ptsCount, item, now);
        if (isChannelPtsUpdate(update)) return this.channelUpdate(update, item, now);
        if (hasQts(update)) return this.qts.offer(update.qts, 1, item, now);
        return [item];
    }

    private item(update: Api.TypeUpdate, peers: EntityMap, origin: UpdateOrigin): Item {
        return { update, peers, missed: false, noDispatch: origin.noDispatch === true };
    }

    private channelUpdate(update: PtsUpdate, item: Item, now: number): Item[] {
        const channelId = channelIdOf(update);
        if (!channelId || !update.pts) return [item];
        const box = this.channel(channelId);
        const applied = box.sequence.offer(update.pts, update.ptsCount, item, now);
        if (box.sequence.gapDeadline() !== undefined) this.active.add(channelId);
        return applied;
    }

    private channelTooLong(update: Api.UpdateChannelTooLong, fromDifference: boolean): void {
        const channelId = update.channelId.toString();
        const known = this.channelPts(channelId);
        if (known === undefined && !fromDifference) return this.requestDifference();
        if (known !== undefined && update.pts && update.pts <= known) return;
        const box = this.channel(channelId);
        box.announcedPts = box.claimed ? update.pts ?? Infinity : undefined;
        if (box.wanted) box.recovering = true;
        else this.requestChannel(channelId, true);
    }

    private affected(pts: number, count: number, channelId?: string, item?: Item): Item[] {
        const now = this.now();
        if (!channelId) return this.pts.offer(pts, count, item, now);
        const box = this.channel(channelId);
        if (box.sequence.pts === undefined) {
            box.sequence.set(pts);
            return [];
        }
        const applied = box.sequence.offer(pts, count, item, now);
        if (box.sequence.gapDeadline() !== undefined) this.active.add(channelId);
        return applied;
    }

    private applySeq(entry: PendingSeq): Item[] {
        const { seqStart, seq } = entry;
        if (seq === 0 && !entry.updates.length) return [];
        if (seqStart !== 0 && seqStart <= this.seq) return [];
        if (this.fetchingDifference || (seqStart !== 0 && seqStart > this.seq + 1)) {
            if (seqStart === 0 || !this.pendingSeq.some((pending) => pending.seqStart === seqStart && pending.seq === seq)) {
                if (this.pendingSeq.length >= MAX_PENDING_SEQ) this.pendingSeq.shift();
                this.pendingSeq.push(entry);
            }
            return [];
        }
        const items = entry.updates.flatMap((update) => this.feed(update, entry.peers, entry.origin));
        if (seq === 0) return items;
        this.seq = seq;
        if (entry.date && entry.date <= this.now() / 1000 + 1 && entry.date > this.date) this.date = entry.date;
        return items;
    }

    private drainSeq(): Item[] {
        if (!this.known || this.fetchingDifference) return [];
        this.pendingSeq.sort((a, b) => a.seqStart - b.seqStart);
        const items: Item[] = [];
        while (this.pendingSeq.length) {
            const entry = this.pendingSeq[0];
            if (entry.seqStart !== 0 && entry.seqStart > this.seq + 1) break;
            this.pendingSeq.shift();
            items.push(...this.applySeq(entry));
        }
        return items;
    }

    private dropUnfillableSeq(): void {
        for (let index = this.pendingSeq.length - 1; index >= 0; index--) {
            const entry = this.pendingSeq[index];
            if (entry.seqStart !== 0 && entry.seqStart > this.seq + 1) this.pendingSeq.splice(index, 1);
        }
    }

    private seqDeadline(): number | undefined {
        if (this.fetchingDifference || !this.pendingSeq.length) return undefined;
        let first = Infinity;
        for (const entry of this.pendingSeq.slice(0, GAP_TIMEOUT_UPDATE_COUNT)) first = Math.min(first, entry.receivedAt);
        return first + GAP_WAIT_MS;
    }

    private beginDifference(): DifferenceRequest {
        this.fetchingDifference = true;
        this.wantDifference = false;
        this.differenceNotBefore = 0;
        this.pts.begin();
        this.qts.begin();
        return this.differenceRequest();
    }

    private differenceRequest(): DifferenceRequest {
        return { pts: this.pts.pts ?? 0, qts: this.qts.pts ?? 0, date: this.date };
    }

    private commonAt(): number | undefined {
        if (!this.known || this.fetchingDifference) return undefined;
        const at = earliest(this.wantDifference ? 0 : undefined, this.pts.gapDeadline(), this.qts.gapDeadline(), this.seqDeadline());
        return at === undefined ? undefined : Math.max(at, this.differenceNotBefore);
    }

    private repairAt(): number | undefined {
        if (!this.known || this.fetchingDifference) return undefined;
        return this.pts.repairDeadline();
    }

    private channelAt(box: ChannelBox): number | undefined {
        if (box.claimed) return undefined;
        const at = earliest(box.wanted ? 0 : undefined, box.sequence.gapDeadline(), box.pollAt);
        return at === undefined ? undefined : Math.max(at, box.notBefore ?? 0);
    }

    private channel(channelId: string): ChannelBox {
        let box = this.channels.get(channelId);
        if (!box) {
            box = { sequence: new PtsSequence<Item>(0), recovering: false, wanted: false, claimed: false };
            this.channels.set(channelId, box);
        }
        return box;
    }

    private emit(items: Item[]): UpdateEnvelope[] {
        const envelopes: UpdateEnvelope[] = [];
        for (const item of items) {
            this.track(item.update);
            if (this.duplicate(item.update) || item.noDispatch) continue;
            envelopes.push({ update: item.update, peers: item.peers, missed: item.missed });
        }
        return envelopes;
    }

    private track(update: DeliveredUpdate): void {
        if (!(update instanceof Api.UpdateNewChannelMessage) || !isMessage(update.message)) return;
        const peer = update.message.peerId;
        if (!(peer instanceof Api.PeerChannel)) return;
        const box = this.channels.get(peer.channelId.toString());
        if (box) box.lastMessageId = Math.max(box.lastMessageId ?? 0, update.message.id);
    }

    private duplicate(update: DeliveredUpdate): boolean {
        if (!(update instanceof Api.UpdateNewMessage) && !(update instanceof Api.UpdateNewChannelMessage)) return false;
        return this.remember(update.message);
    }

    remember(message: Api.TypeMessage): boolean {
        if (!isMessage(message) || !utils.isPosted(message) || message.peerId === undefined) return false;
        let peerId: string;
        try {
            peerId = utils.getPeerId(message.peerId);
        } catch {
            return false;
        }
        const key = `${peerId}:${message.id}`;
        if (this.recent.has(key)) return true;
        this.recent.add(key);
        this.recentOrder.push(key);
        if (this.recentOrder.length > RECENT_MESSAGE_BUFFER_SIZE) this.recent.delete(this.recentOrder.shift()!);
        return false;
    }
}

function covers(seen: number | undefined, top: number | undefined, messages: { id: number }[]): boolean {
    if (seen === undefined || top === undefined) return false;
    return top <= seen || messages.filter((message) => message.id > seen && message.id <= top).length === top - seen;
}

function ownMessageIds(sequence: PtsSequence<Item>): Set<number | undefined> {
    return new Set(sequence.held.filter(({ noDispatch }) => noDispatch).map(({ update }) => newMessageIdOf(update)));
}

function earliest(...values: (number | undefined)[]): number | undefined {
    let result: number | undefined;
    for (const value of values) {
        if (value !== undefined && (result === undefined || value < result)) result = value;
    }
    return result;
}
