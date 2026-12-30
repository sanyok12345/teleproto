import bigInt = require("big-integer");
import { Api } from "../../tl";
import { returnBigInt } from "../../Helpers";
import type { TelegramClient } from "../TelegramClient";
import { ChannelScheduler, ChannelPollCancelledError } from "./ChannelScheduler";
import type { ChannelBackfill, ChannelOutcome, MessageBox } from "./MessageBox";
import { TypeNotFoundError } from "../../errors";
import { ANSWER_DEADLINE_MS, nextRetryDelaySeconds, type UpdateEnvelope } from "./updateKinds";

const DIFFERENCE_LIMIT_USER = 100;
const DIFFERENCE_LIMIT_BOT = 100_000;
const PEER_DIALOGS_BATCH = 100;
const PEER_DIALOGS_KEY = "peerDialogs";
const PROBE_MAX_PAGES = 50;
const HISTORY_PAGE_LIMIT = 100;
const MAX_GAP_PAUSE_MS = 5000;
const FLOOD_WAIT = /^FLOOD_(?:PREMIUM_)?WAIT(?:_|$)/;

export interface ChannelPollingState {
    pendingRequests: number;
    activeRequests: number;
    pausedUntil?: number;
    requestInterval?: number;
    channels: {
        channelId: string;
        lastPolledAt?: number;
        lastDelayMs?: number;
        nextPollAt?: number;
    }[];
}

export interface ChannelUpdatesHost {
    readonly client: TelegramClient;
    readonly box: MessageBox;
    generation(): number;
    isCurrent(generation: number): boolean;
    deliver(envelopes: UpdateEnvelope[]): void;
    saveEntities(tlo: unknown): Promise<void>;
    saveState(): void;
    pump(): void;
}

interface PtsRequest {
    input: Api.InputChannel;
    waiters: ((dialog: Api.Dialog | undefined) => void)[];
}

interface Timing {
    lastPolledAt: number;
    lastDelayMs: number;
}

type Outcome = ChannelOutcome | "drop";

export class ChannelUpdates {
    private readonly watched = new Map<string, number>();
    private readonly inputs = new Map<string, Api.TypeInputChannel>();
    private readonly initializing = new Map<string, Promise<void>>();
    private readonly running = new Map<string, Promise<void>>();
    private readonly retryDelays = new Map<string, number>();
    private readonly backfills = new Map<string, number>();
    private readonly timing = new Map<string, Timing>();
    private readonly scheduler: ChannelScheduler;
    private readonly requests = new WeakSet<object>();
    private readonly ptsRequests = new Map<string, PtsRequest>();
    private ptsBatch?: Promise<void>;

    constructor(private readonly host: ChannelUpdatesHost) {
        this.scheduler = new ChannelScheduler(host.client._channelPollRequestInterval, host.client._channelPollConcurrency);
    }

    private get client() {
        return this.host.client;
    }

    private get box() {
        return this.host.box;
    }

    start() {
        this.scheduler.start();
    }

    stop() {
        this.scheduler.stop();
        this.watched.clear();
        this.initializing.clear();
        this.running.clear();
        this.retryDelays.clear();
        this.backfills.clear();
        this.timing.clear();
        if (this.client._destroyed) this.inputs.clear();
    }

    reset() {
        this.inputs.clear();
    }

    async watch(channelId: string, inputChannel: Api.TypeInputChannel, signal?: AbortSignal, backfill = 0): Promise<void> {
        if (signal?.aborted) return;
        const generation = this.host.generation();
        if (!this.host.isCurrent(generation)) throw new Error("Update manager is stopped");
        const watching = this.watched.get(channelId) ?? 0;
        this.watched.set(channelId, watching + 1);
        this.inputs.set(channelId, inputChannel);
        if (backfill > 0) this.backfills.set(channelId, Math.max(this.backfills.get(channelId) ?? 0, backfill));
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            if (this.host.isCurrent(generation)) this.release(channelId);
        };
        let task = this.initializing.get(channelId);
        if (!task && (watching === 0 || !this.box.channelPts(channelId))) {
            const created = this.arm(channelId, inputChannel, generation);
            task = created;
            this.initializing.set(channelId, created);
            void created
                .finally(() => {
                    if (this.initializing.get(channelId) === created) this.initializing.delete(channelId);
                })
                .catch(() => {});
        }
        const pending = task ?? Promise.resolve();
        if (!signal) {
            await pending.catch((error) => {
                release();
                throw error;
            });
            return;
        }
        await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
                release();
                resolve();
            };
            signal.addEventListener("abort", onAbort, { once: true });
            pending.then(resolve, (error) => {
                signal.removeEventListener("abort", onAbort);
                release();
                reject(error);
            });
        });
    }

    release(channelId: string) {
        const watching = this.watched.get(channelId);
        if (!watching) return;
        if (watching > 1) {
            this.watched.set(channelId, watching - 1);
            return;
        }
        this.watched.delete(channelId);
        this.timing.delete(channelId);
        this.backfills.delete(channelId);
        this.scheduler.cancel(channelId);
        this.box.stopPolling(channelId);
        this.host.pump();
    }

    watchedIds(): string[] {
        return [...this.watched.keys()];
    }

    get polling(): ChannelPollingState {
        return {
            ...this.scheduler.state,
            channels: this.watchedIds().map((channelId) => {
                const timing = this.timing.get(channelId);
                return {
                    channelId,
                    lastPolledAt: timing?.lastPolledAt,
                    lastDelayMs: timing?.lastDelayMs,
                    nextPollAt: this.box.nextChannelAt(channelId),
                };
            }),
        };
    }

    handleFloodWait(request: object, seconds: number): boolean {
        if (!this.requests.has(request)) return false;
        if (Number.isFinite(seconds) && seconds > 0) this.scheduler.pause(seconds * 1000);
        return true;
    }

    fetch(channelId: string): void {
        const task = this.run(channelId, this.host.generation());
        this.running.set(channelId, task);
        void task.finally(() => {
            if (this.running.get(channelId) === task) this.running.delete(channelId);
        });
    }

    private async arm(channelId: string, inputChannel: Api.TypeInputChannel, generation: number): Promise<void> {
        const known = !!this.box.channelPts(channelId);
        if (!known) {
            const start = await this.readStart(channelId, inputChannel);
            if (!this.host.isCurrent(generation) || !this.watched.has(channelId)) return;
            this.box.seedChannel(channelId, start.pts, start.topMessageId);
            this.host.saveState();
        }
        this.box.requestChannel(channelId, known);
        this.host.pump();
        await this.running.get(channelId);
    }

    private async run(channelId: string, generation: number): Promise<void> {
        const current = () => this.host.isCurrent(generation);
        let outcome: Outcome;
        try {
            outcome = await this.pull(channelId, current);
        } catch (error) {
            if (!current()) return;
            outcome = await this.recover(channelId, error, current);
        }
        if (!current()) return;
        if (outcome === "drop") {
            this.drop(channelId);
            return;
        }
        this.host.deliver(this.box.endChannelDifference(channelId, outcome));
        if (outcome.retryInMs === undefined) {
            if (this.box.hasChannelGap(channelId)) this.box.postponeChannel(channelId, Math.min(this.nextRetryDelay(channelId), MAX_GAP_PAUSE_MS));
            else this.retryDelays.delete(channelId);
        }
        this.host.saveState();
        this.host.pump();
    }

    private async pull(channelId: string, current: () => boolean): Promise<Outcome> {
        if (this.client.updates.authorizationError) return {};
        const input = await this.resolve(channelId);
        if (!current()) return {};
        if (!input) {
            this.client._log.warn(`Cannot resolve channel ${channelId}, skipping its difference`);
            const pts = this.box.channelPts(channelId);
            if (!pts) return "drop";
            this.box.resetChannel(channelId, pts);
            return {};
        }
        if (!this.box.channelPts(channelId)) {
            const pts = await this.probePts(channelId, input);
            if (!current()) return {};
            this.box.seedChannel(channelId, pts);
        }
        let timeoutS: number | undefined;
        for (;;) {
            let requestPts = 0;
            let diff: Api.updates.TypeChannelDifference;
            try {
                diff = await this.invoke(
                    channelId,
                    () => {
                        requestPts = this.box.beginChannelDifference(channelId) ?? 0;
                        return new Api.updates.GetChannelDifference({
                            channel: input,
                            filter: new Api.ChannelMessagesFilterEmpty(),
                            pts: Math.max(requestPts, 1),
                            limit: requestPts > 0 ? this.differenceLimit() : 1,
                            force: true,
                        });
                    },
                    true,
                );
            } catch (error) {
                if (!(error instanceof TypeNotFoundError) || !current()) throw error;
                this.client._log.warn(`Skipping the updates of channel ${channelId} that cannot be read: ${error}`);
                const pts = await this.probePts(channelId, input);
                if (!current()) return {};
                this.host.deliver(this.box.skipChannel(channelId, pts));
                break;
            }
            if (!current()) return {};
            timeoutS = diff.timeout;
            if (!(diff instanceof Api.updates.ChannelDifferenceEmpty)) {
                this.client._entityCache.add(diff);
                await this.host.saveEntities(diff);
                if (!current()) return {};
            }
            const backfill = diff instanceof Api.updates.ChannelDifferenceTooLong
                ? await this.backfill(channelId, input, diff, current)
                : undefined;
            if (!current()) return {};
            this.host.deliver(this.box.applyChannelDifference(channelId, requestPts, diff, backfill));
            this.host.saveState();
            if (diff.final) break;
        }
        if (!this.watched.has(channelId)) return {};
        return { pollInMs: timeoutS && timeoutS > 0 ? timeoutS * 1000 : this.client._channelPollInterval };
    }

    private async recover(channelId: string, error: unknown, current: () => boolean): Promise<Outcome> {
        if (error instanceof ChannelPollCancelledError) return {};
        if (this.client.updates._suspendAuthorization(error)) return {};
        const message = (error as { errorMessage?: string })?.errorMessage;
        if (message === "CHANNEL_PRIVATE" || message === "CHANNEL_INVALID") {
            this.client._log.info(`Channel ${channelId} is inaccessible (${message}), dropping it`);
            return "drop";
        }
        this.client._log.warn(`updates.getChannelDifference for ${channelId} failed: ${error}`);
        if (message === "PERSISTENT_TIMESTAMP_INVALID") await this.resetPts(channelId, current);
        return { retryInMs: this.nextRetryDelay(channelId) };
    }

    private async backfill(
        channelId: string,
        input: Api.TypeInputChannel,
        diff: Api.updates.ChannelDifferenceTooLong,
        current: () => boolean,
    ): Promise<ChannelBackfill | undefined> {
        const limit = Math.max(this.client._channelGapBackfill, this.backfills.get(channelId) ?? 0);
        const seen = this.box.lastMessageId(channelId);
        const top = diff.dialog instanceof Api.Dialog ? diff.dialog.topMessage : undefined;
        if (!limit || seen === undefined || !top || top <= seen + 1 || !(input instanceof Api.InputChannel)) return undefined;
        const peer = new Api.InputPeerChannel({ channelId: input.channelId, accessHash: input.accessHash });
        const result: ChannelBackfill = { messages: [], users: [], chats: [], complete: false };
        let offsetId = top + 1;
        try {
            while (result.messages.length < limit) {
                const want = Math.min(HISTORY_PAGE_LIMIT, limit - result.messages.length);
                const page = await this.invoke(channelId, () => new Api.messages.GetHistory({
                    peer,
                    offsetId,
                    offsetDate: 0,
                    addOffset: 0,
                    limit: want,
                    maxId: 0,
                    minId: seen,
                    hash: bigInt.zero,
                }));
                if (!current()) return undefined;
                if (page instanceof Api.messages.MessagesNotModified) break;
                this.client._entityCache.add(page);
                await this.host.saveEntities(page);
                if (!current()) return undefined;
                const batch = page.messages.filter((message) => message.id > seen && message.id < offsetId);
                result.messages.push(...batch);
                result.users.push(...page.users);
                result.chats.push(...page.chats);
                if (page.messages.length < want || !batch.length) {
                    result.complete = true;
                    break;
                }
                offsetId = Math.min(...batch.map((message) => message.id));
                if (offsetId <= seen + 1) {
                    result.complete = true;
                    break;
                }
            }
        } catch (error) {
            if (!current()) return undefined;
            this.client._log.warn(`Cannot backfill the gap of channel ${channelId}: ${error}`);
            if (!result.messages.length) return undefined;
        }
        return result;
    }

    retryNow(): void {
        for (const channelId of this.retryDelays.keys()) this.box.requestChannel(channelId, false);
        this.retryDelays.clear();
    }

    private nextRetryDelay(channelId: string): number {
        const delayS = nextRetryDelaySeconds(this.retryDelays.get(channelId) ?? 0);
        this.retryDelays.set(channelId, delayS);
        return Math.max(delayS * 1000 * (0.8 + Math.random() * 0.4), (this.scheduler.state.pausedUntil ?? 0) - Date.now());
    }

    private differenceLimit(): number {
        return this.client._bot ? DIFFERENCE_LIMIT_BOT : DIFFERENCE_LIMIT_USER;
    }

    private invoke<R extends Api.AnyRequest>(channelId: string, create: () => R, poll = false): Promise<R["__response"]> {
        const generation = this.host.generation();
        return this.schedule(channelId, create, poll, generation).catch((error) => {
            if (!FLOOD_WAIT.test((error as { errorMessage?: string })?.errorMessage ?? "") || !this.host.isCurrent(generation)) throw error;
            return this.invoke(channelId, create, poll);
        });
    }

    private schedule<R extends Api.AnyRequest>(channelId: string, create: () => R, poll: boolean, generation: number): Promise<R["__response"]> {
        const queuedAt = Date.now();
        return this.scheduler.schedule(channelId, async () => {
            if (!this.host.isCurrent(generation)) throw new ChannelPollCancelledError();
            if (this.client.updates.authorizationError) throw this.client.updates.authorizationError;
            const request = create();
            this.requests.add(request);
            if (poll) {
                const now = Date.now();
                this.timing.set(channelId, { lastPolledAt: now, lastDelayMs: now - queuedAt });
            }
            try {
                return await this.client.invoke(request, undefined, {
                    timeout: ANSWER_DEADLINE_MS,
                    maxRetryCount: poll ? 0 : undefined,
                });
            } catch (error) {
                if (this.host.isCurrent(generation)) {
                    this.client.updates._suspendAuthorization(error);
                    const flood = error as { errorMessage?: string; seconds?: number };
                    if (FLOOD_WAIT.test(flood.errorMessage ?? "")) this.handleFloodWait(request, flood.seconds ?? 0);
                }
                throw error;
            } finally {
                this.requests.delete(request);
            }
        });
    }

    private async readStart(channelId: string, inputChannel: Api.TypeInputChannel): Promise<{ pts: number; topMessageId?: number }> {
        if (!this.client._bot && inputChannel instanceof Api.InputChannel) {
            const dialog = await this.peerDialog(channelId, inputChannel);
            if (dialog?.pts) return { pts: dialog.pts, topMessageId: dialog.topMessage };
        }
        return { pts: await this.probePts(channelId, inputChannel) };
    }

    private peerDialog(channelId: string, input: Api.InputChannel): Promise<Api.Dialog | undefined> {
        return new Promise((resolve) => {
            const pending = this.ptsRequests.get(channelId);
            if (pending) pending.waiters.push(resolve);
            else this.ptsRequests.set(channelId, { input, waiters: [resolve] });
            this.ptsBatch ??= this.loadPeerDialogs().finally(() => {
                this.ptsBatch = undefined;
            });
        });
    }

    private async loadPeerDialogs(): Promise<void> {
        while (this.ptsRequests.size) {
            let batch: [string, PtsRequest][] = [];
            const found = new Map<string, Api.Dialog>();
            try {
                const result = await this.invoke(PEER_DIALOGS_KEY, () => {
                    if (!batch.length) {
                        batch = [...this.ptsRequests].slice(0, PEER_DIALOGS_BATCH);
                        for (const [channelId] of batch) this.ptsRequests.delete(channelId);
                    }
                    return new Api.messages.GetPeerDialogs({
                        peers: batch.map(([, request]) => new Api.InputPeerChannel({
                            channelId: request.input.channelId,
                            accessHash: request.input.accessHash,
                        })),
                    });
                });
                this.client._entityCache.add(result);
                await this.host.saveEntities(result);
                for (const dialog of result.dialogs) {
                    if (dialog instanceof Api.Dialog && dialog.peer instanceof Api.PeerChannel) {
                        found.set(dialog.peer.channelId.toString(), dialog);
                    }
                }
            } catch (error) {
                if (!batch.length) {
                    batch = [...this.ptsRequests];
                    this.ptsRequests.clear();
                }
                this.client._log.debug(`messages.getPeerDialogs failed, probing ${batch.length} channels: ${error}`);
            }
            for (const [channelId, request] of batch) {
                const dialog = found.get(channelId);
                for (const waiter of request.waiters) waiter(dialog);
            }
        }
    }

    private async probePts(channelId: string, inputChannel: Api.TypeInputChannel): Promise<number> {
        let pts = 1;
        let limit = 1;
        for (let page = 0; page < PROBE_MAX_PAGES; page++) {
            const diff = await this.invoke(
                channelId,
                () =>
                    new Api.updates.GetChannelDifference({
                        channel: inputChannel,
                        filter: new Api.ChannelMessagesFilterEmpty(),
                        pts,
                        limit,
                        force: true,
                    }),
            );
            this.client._entityCache.add(diff);
            if (diff instanceof Api.updates.ChannelDifferenceTooLong) {
                return diff.dialog instanceof Api.Dialog && diff.dialog.pts ? diff.dialog.pts : pts;
            }
            pts = Math.max(diff.pts, pts);
            if (diff instanceof Api.updates.ChannelDifferenceEmpty || diff.final) return pts;
            limit = this.differenceLimit();
        }
        return pts;
    }

    private async resetPts(channelId: string, current: () => boolean) {
        const inputChannel = await this.resolve(channelId);
        if (!inputChannel || !current()) return;
        try {
            const pts = await this.probePts(channelId, inputChannel);
            if (!current()) return;
            this.client._log.info(`Channel ${channelId} pts was reset to ${pts}`);
            this.box.resetChannel(channelId, pts);
            this.host.saveState();
        } catch (error) {
            if (current()) this.client._log.warn(`Cannot reset pts of channel ${channelId}: ${error}`);
        }
    }

    private async resolve(channelId: string): Promise<Api.TypeInputChannel | undefined> {
        const known = this.inputs.get(channelId);
        if (known) return known;
        try {
            const input = await this.client.getInputEntity(new Api.PeerChannel({ channelId: returnBigInt(channelId) }));
            if (input instanceof Api.InputPeerChannel) {
                const channel = new Api.InputChannel({ channelId: input.channelId, accessHash: input.accessHash });
                this.inputs.set(channelId, channel);
                return channel;
            }
        } catch {}
        return undefined;
    }

    private drop(channelId: string) {
        this.watched.delete(channelId);
        this.inputs.delete(channelId);
        this.timing.delete(channelId);
        this.retryDelays.delete(channelId);
        this.scheduler.cancel(channelId);
        this.box.forgetChannel(channelId);
        this.host.saveState();
    }
}
