import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { UpdateConnectionState } from "../../network";
import { ChannelUpdates, type ChannelPollingState } from "./ChannelUpdates";
import { MessageBox, type DifferenceRequest, type UpdateState } from "./MessageBox";
import { ANSWER_DEADLINE_MS, nextRetryDelaySeconds, type DispatchPayload, type UpdateEnvelope } from "./updateKinds";

export type { ChannelPollingState } from "./ChannelUpdates";
export type { UpdateState } from "./MessageBox";

const STATE_CHECK_AFTER_MS = 300_000;
const STATE_CHECK_JITTER_MS = 60_000;
const STATE_SAVE_DELAY_MS = 50;
const MAX_DATE = 2147483647;

export class UpdateManager {
    lastUpdateTime = 0;
    generation = 0;
    readonly client: TelegramClient;

    private readonly box: MessageBox;
    private readonly channels: ChannelUpdates;
    private initializing?: Promise<void>;
    private difference?: Promise<void>;
    private timer?: NodeJS.Timeout;
    private saveTimer?: NodeJS.Timeout;
    private retryDelayS = 0;
    private stateCheckAfterMs = 0;
    private running = false;

    constructor(client: TelegramClient) {
        this.client = client;
        this.box = new MessageBox({
            log: {
                debug: (message) => client._log.debug(message),
                info: (message) => client._log.info(message),
                warn: (message) => client._log.warn(message),
            },
        });
        this.channels = new ChannelUpdates({
            client,
            box: this.box,
            generation: () => this.generation,
            isCurrent: (generation) => this.isCurrent(generation),
            deliver: (envelopes) => this.deliver(envelopes),
            saveEntities: (tlo) => this.saveEntities(tlo),
            saveState: () => this.saveState(),
            pump: () => this.pump(),
        });
    }

    get state(): UpdateState | undefined {
        return this.box.state;
    }

    set state(value: UpdateState | undefined) {
        if (value) this.refreshFromState(value);
        else this.box.dropState();
    }

    channelPts(channelId: string): number | undefined {
        return this.box.channelPts(channelId);
    }

    remember(message: Api.TypeMessage): void {
        this.box.remember(message);
    }

    get isRunning(): boolean {
        return this.running;
    }

    get polling(): ChannelPollingState {
        return this.channels.polling;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        this.channels.start();
        this.client.updates._resume();
    }

    stop(): void {
        this.flushState();
        this.running = false;
        this.generation++;
        this.channels.stop();
        this.client.updates._pause();
        this.initializing = this.difference = undefined;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.box.suspend();
        this.retryDelayS = 0;
    }

    reset(): void {
        this.client.updates._pause();
        this.box.reset();
        this.lastUpdateTime = 0;
        this.channels.reset();
        this.client.session.setUpdateState(undefined);
    }

    isCurrent(generation: number): boolean {
        return this.running && this.generation === generation;
    }

    receive(update: Api.TypeUpdate | Api.TypeUpdates | UpdateConnectionState | number): void {
        try {
            if (typeof update === "number" || update instanceof UpdateConnectionState) {
                const state = typeof update === "number" ? ([-1, 0, 1].includes(update) ? new UpdateConnectionState(update) : undefined) : update;
                if (state) {
                    this.client._updateDispatcher
                        .dispatch(state)
                        .catch((e) => this.client._log.error(`Error dispatching connection state: ${e}`));
                }
                return;
            }
            const inner = (update as { updates?: unknown[] }).updates ?? [update];
            if (inner.some((item) => item instanceof Api.UpdateConfig)) void this.client._reloadConfig();
            this.onUpdates(update);
        } catch (e) {
            this.client._log.error(`Error handling update: ${e}`);
        }
    }

    onUpdates(update: Api.TypeUpdate | Api.TypeUpdates, noDispatch = false, request?: unknown): void {
        if (!this.running) return;
        try {
            this.lastUpdateTime = Date.now();
            this.client._entityCache.add(update as never);
            void this.saveEntities(update);
            this.deliver(this.box.process(update, { noDispatch, request }));
            this.settle();
        } catch (e) {
            this.client._log.error(`Error in onUpdates: ${e}`);
        }
    }

    applyAffected(pts: number, ptsCount: number, channelId?: string): void {
        if (!this.running || !this.box.state) return;
        this.deliver(this.box.applyAffected(pts, ptsCount, channelId));
        this.settle();
    }

    async catchUp(): Promise<void> {
        const generation = this.generation;
        if (!this.isCurrent(generation) || this.client.updates.authorizationError) return;
        this.channels.retryNow();
        try {
            if (!this.box.state) await this.ensureState();
            else await this.fetchDifference();
        } catch (e) {
            if (!this.isCurrent(generation) || this.client.updates._suspendAuthorization(e)) return;
            this.client._log.error(`Error during catch up: ${e}`);
        }
    }

    watchChannel(
        channelId: string,
        inputChannel: Api.TypeInputChannel,
        signal?: AbortSignal,
        options: { backfill?: number } = {},
    ): Promise<void> {
        return this.channels.watch(channelId, inputChannel, signal, options.backfill);
    }

    releaseChannel(channelId: string): void {
        this.channels.release(channelId);
    }

    watchedChannelIds(): string[] {
        return this.channels.watchedIds();
    }

    handleChannelFloodWait(request: object, seconds: number): boolean {
        return this.channels.handleFloodWait(request, seconds);
    }

    async ensureState(): Promise<void> {
        if (this.initializing) return this.initializing;
        const generation = this.generation;
        if (this.box.state || !this.isCurrent(generation) || this.client.updates.authorizationError) return;
        const task = this.initState(generation);
        this.initializing = task;
        try {
            await task;
        } finally {
            if (this.initializing === task) this.initializing = undefined;
        }
    }

    refreshFromState(state: UpdateState): void {
        this.deliver(this.box.setState(state));
        this.saveState();
        this.pump();
    }

    isStale(): boolean {
        if (!this.box.state) return false;
        this.stateCheckAfterMs ||= STATE_CHECK_AFTER_MS + Math.random() * STATE_CHECK_JITTER_MS;
        return Date.now() - this.lastUpdateTime > this.stateCheckAfterMs;
    }

    async recoverIfStale(): Promise<void> {
        if (!this.isStale() || this.box.differenceRunning) return;
        this.stateCheckAfterMs = 0;
        this.lastUpdateTime = Date.now();
        try {
            const server = await this.ask(new Api.updates.GetState());
            const local = this.box.state;
            if (!local || server.pts > local.pts || server.qts > local.qts || server.seq > local.seq) {
                this.client._log.debug("Server state moved during a quiet period, fetching difference");
                await this.fetchDifference();
            }
        } catch (error) {
            if (this.client.updates._suspendAuthorization(error)) return;
            await this.fetchDifference();
        }
    }

    requestDifference(): void {
        if (!this.box.state) {
            void this.ensureState();
            return;
        }
        this.box.requestDifference();
        this.pump();
    }

    dispatch(update: Api.TypeUpdate, payload: DispatchPayload): void {
        if (!this.running) return;
        this.deliver(this.box.filter([{ update, peers: payload.entities ?? new Map(), missed: payload.missed === true }]));
    }

    async saveEntities(tlo: unknown): Promise<void> {
        try {
            await this.client.session.processEntities(tlo);
        } catch (e) {
            this.client._log.warn(`session.processEntities failed: ${e}`);
        }
    }

    saveState() {
        if (this.saveTimer) return;
        this.saveTimer = setTimeout(() => this.flushState(), STATE_SAVE_DELAY_MS);
        this.saveTimer.unref?.();
    }

    private flushState() {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
        const snapshot = this.box.snapshot();
        if (!snapshot) return;
        try {
            this.client.session.setUpdateState(snapshot);
        } catch (error) {
            this.client._log.warn(`Failed to save update state: ${error}`);
        }
    }

    private async initState(generation: number) {
        try {
            const stored = this.client.session.getUpdateState();
            let state: UpdateState;
            let resume = false;
            if (stored && stored.pts > 0 && this.client._catchUp) {
                this.client._log.info(`Resuming updates from saved state pts=${stored.pts} qts=${stored.qts} date=${stored.date}`);
                this.box.restore(stored);
                state = stored;
                resume = true;
            } else {
                if (stored && stored.pts > 0) this.client._log.info("Skipping the updates missed while offline");
                state = await this.ask(new Api.updates.GetState());
                if (!this.isCurrent(generation)) return;
            }
            this.lastUpdateTime = Date.now();
            this.retryDelayS = 0;
            this.deliver(this.box.setState(state));
            this.saveState();
            if (resume) await this.fetchDifference();
            else this.pump();
        } catch (error) {
            if (!this.isCurrent(generation) || this.client.updates._suspendAuthorization(error)) return;
            this.retryDelayS = nextRetryDelaySeconds(this.retryDelayS);
            this.client._log.warn(`updates.getState failed, retrying in ${Math.round(this.retryDelayS)}s: ${error}`);
            clearTimeout(this.timer);
            this.timer = setTimeout(() => void this.ensureState(), this.retryDelayS * 1000);
        }
    }

    private ask<R extends Api.AnyRequest>(request: R): Promise<R["__response"]> {
        return this.client.invoke(request, undefined, { timeout: ANSWER_DEADLINE_MS });
    }

    private async fetchDifference(): Promise<void> {
        this.box.requestDifference();
        this.pump();
        await this.difference;
    }

    private settle(): void {
        if (this.box.stateRequired) void this.ensureState();
        this.saveState();
        this.pump();
    }

    private deliver(envelopes: readonly UpdateEnvelope[]): void {
        if (!this.running) return;
        for (const { update, peers, missed } of envelopes) {
            (update as unknown as { _entities: Map<string, unknown> })._entities = peers;
            if (missed) Object.defineProperty(update, "missed", { value: true, configurable: true });
            this.client._updateDispatcher.dispatch(update).catch((e) => this.client._log.error(`Error dispatching update: ${e}`));
        }
    }

    private pump(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.running || this.client.updates.authorizationError) return;
        const work = this.box.takeDue();
        if (work.difference) this.startDifference(work.difference);
        if (work.repair !== undefined) void this.repair(work.repair);
        for (const channelId of work.channels) this.channels.fetch(channelId);
        const at = this.box.nextDeadline();
        if (at !== undefined) this.timer = setTimeout(() => this.pump(), Math.max(0, at - Date.now()));
    }

    private startDifference(request: DifferenceRequest): void {
        const task = this.runDifference(this.generation, request);
        this.difference = task;
        void task.finally(() => {
            if (this.difference === task) this.difference = undefined;
        });
    }

    private async runDifference(generation: number, request: DifferenceRequest): Promise<void> {
        let retryInMs: number | undefined;
        try {
            let next: DifferenceRequest | undefined = request;
            while (next) {
                const diff: Api.updates.TypeDifference = await this.ask(new Api.updates.GetDifference(next));
                if (!this.isCurrent(generation)) return;
                if (diff instanceof Api.updates.Difference || diff instanceof Api.updates.DifferenceSlice) {
                    this.client._entityCache.add(diff);
                    await this.saveEntities(diff);
                    if (!this.isCurrent(generation)) return;
                }
                const result = this.box.applyDifference(diff);
                this.deliver(result.updates);
                this.saveState();
                next = result.next;
            }
            this.retryDelayS = 0;
        } catch (error) {
            if (!this.isCurrent(generation)) return;
            if (!this.client.updates._suspendAuthorization(error)) {
                if ((error as { errorMessage?: string })?.errorMessage === "PERSISTENT_TIMESTAMP_INVALID") {
                    this.client._log.warn("Saved update state is invalid, reinitializing it");
                    this.box.dropState();
                    this.client.session.setUpdateState(undefined);
                    void this.ensureState();
                    return;
                }
                this.retryDelayS = nextRetryDelaySeconds(this.retryDelayS);
                retryInMs = this.retryDelayS * 1000;
                this.client._log.warn(`updates.getDifference failed: ${error}`);
                this.client._log.debug(`Retrying updates.getDifference in ${Math.round(this.retryDelayS)}s`);
            }
        }
        if (!this.isCurrent(generation)) return;
        this.deliver(this.box.endDifference(retryInMs));
        this.saveState();
        this.pump();
    }

    private async repair(pts: number): Promise<void> {
        const generation = this.generation;
        let diff: Api.updates.TypeDifference;
        try {
            diff = await this.ask(
                new Api.updates.GetDifference({ pts, ptsLimit: 1, ptsTotalLimit: 0, date: MAX_DATE, qts: 0, qtsLimit: 0 }),
            );
        } catch {
            return;
        }
        if (!this.isCurrent(generation)) return;
        if (diff instanceof Api.updates.Difference || diff instanceof Api.updates.DifferenceSlice) {
            this.client._entityCache.add(diff);
            await this.saveEntities(diff);
            if (!this.isCurrent(generation)) return;
        }
        this.deliver(this.box.applyRepair(pts, diff));
        this.saveState();
        this.pump();
    }
}
