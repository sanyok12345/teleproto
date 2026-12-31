import { Api } from "../../../tl";
import type { MessageBox } from "../state/MessageBox";
import { toClockTime } from "../steadyClock";
import type { UpdatesHost } from "../UpdatesHost";
import { ChannelDialogs } from "./ChannelDialogs";
import { ChannelInputs } from "./ChannelInputs";
import { ChannelRecovery } from "./ChannelRecovery";
import { ChannelRequests } from "./ChannelRequests";
import { WatchedChannels } from "./WatchedChannels";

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

export interface ChannelUpdatesHost extends UpdatesHost {
    saveEntities(tlo: unknown): Promise<void>;
}

export class ChannelUpdates {
    private readonly box: MessageBox;
    private readonly requests: ChannelRequests;
    private readonly dialogs: ChannelDialogs;
    private readonly inputs: ChannelInputs;
    private readonly recovery: ChannelRecovery;
    private readonly watched = new WatchedChannels();
    private readonly starting = new Map<string, Promise<void>>();

    constructor(private readonly host: ChannelUpdatesHost) {
        this.box = host.box;
        this.requests = new ChannelRequests(host);
        this.dialogs = new ChannelDialogs(host.client, this.requests);
        this.inputs = new ChannelInputs(host.client);
        this.recovery = new ChannelRecovery(host, this.requests, this.inputs, this.watched);
    }

    start() {
        this.requests.scheduler.start();
    }

    stop() {
        this.requests.stop();
        this.recovery.stop();
        this.watched.clear();
        this.starting.clear();
        if (this.host.client._destroyed) this.inputs.clear();
    }

    reset() {
        this.inputs.clear();
    }

    async watch(channelId: string, inputChannel: Api.TypeInputChannel, signal?: AbortSignal, backfill = 0): Promise<void> {
        if (signal?.aborted) return;
        const generation = this.host.generation();
        if (!this.host.isCurrent(generation)) throw new Error("Update manager is stopped");
        const isRunning = this.watched.has(channelId) && !!this.box.channelPts(channelId);
        this.watched.add(channelId, backfill);
        this.inputs.set(channelId, inputChannel);
        const started = this.starting.get(channelId) ?? (isRunning ? Promise.resolve() : this.startPolling(channelId, inputChannel));
        const release = () => {
            if (this.host.isCurrent(generation)) this.release(channelId);
        };
        await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
                release();
                resolve();
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            started.then(resolve, (error) => {
                if (signal?.aborted) return;
                signal?.removeEventListener("abort", onAbort);
                release();
                reject(error);
            });
        });
    }

    release(channelId: string) {
        if (!this.watched.has(channelId)) return;
        this.watched.leave(channelId);
        if (this.watched.has(channelId)) return;
        this.requests.cancel(channelId);
        this.box.stopPolling(channelId);
        this.host.pump();
    }

    watchedIds(): string[] {
        return this.watched.ids;
    }

    get polling(): ChannelPollingState {
        const channels = this.watched.ids.map((channelId) => {
            const { lastPolledAt, lastDelayMs } = this.requests.timingOf(channelId);
            return { channelId, lastPolledAt, lastDelayMs, nextPollAt: toClockTime(this.box.nextChannelAt(channelId)) };
        });
        return { ...this.requests.scheduler.state, channels };
    }

    handleFloodWait(request: object, seconds: number): boolean {
        return this.requests.handleFloodWait(request, seconds);
    }

    fetch(channelId: string): void {
        this.recovery.start(channelId);
    }

    retryNow(): void {
        this.recovery.retryNow();
    }

    private startPolling(channelId: string, input: Api.TypeInputChannel): Promise<void> {
        const task = this.firstPoll(channelId, input, this.host.generation());
        const forget = () => {
            if (this.starting.get(channelId) === task) this.starting.delete(channelId);
        };
        this.starting.set(channelId, task);
        void task.then(forget, forget);
        return task;
    }

    private async firstPoll(channelId: string, input: Api.TypeInputChannel, generation: number): Promise<void> {
        const isKnown = !!this.box.channelPts(channelId);
        if (!isKnown) {
            const { pts, topMessage } = await this.readPosition(channelId, input);
            if (!this.host.isCurrent(generation) || !this.watched.has(channelId)) return;
            this.box.seedChannel(channelId, pts, topMessage);
            this.host.saveState();
        }
        this.box.requestChannel(channelId, isKnown);
        this.host.pump();
        await this.recovery.running(channelId);
    }

    private async readPosition(channelId: string, input: Api.TypeInputChannel): Promise<{ pts?: number; topMessage?: number }> {
        const isUser = !this.host.client._bot;
        const dialog = isUser && input instanceof Api.InputChannel ? await this.dialogs.find(channelId, input) : undefined;
        return dialog?.pts ? dialog : { pts: await this.requests.readPts(channelId, input) };
    }
}
