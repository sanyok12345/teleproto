import type { TelegramClient } from "../../TelegramClient";
import { MAX_GAP_PAUSE_MS, nextRetryDelaySeconds } from "../retryPauses";
import type { ChannelOutcome } from "../state/ChannelBox";
import type { MessageBox } from "../state/MessageBox";
import type { UpdatesHost } from "../UpdatesHost";
import { ChannelDifference } from "./ChannelDifference";
import type { ChannelInputs } from "./ChannelInputs";
import type { ChannelRequests } from "./ChannelRequests";
import { ChannelPollCancelledError } from "./ChannelScheduler";
import type { WatchedChannels } from "./WatchedChannels";

const INACCESSIBLE = new Set(["CHANNEL_PRIVATE", "CHANNEL_INVALID"]);

type Outcome = ChannelOutcome | "drop";

export class ChannelRecovery {
    private readonly client: TelegramClient;
    private readonly box: MessageBox;
    private readonly tasks = new Map<string, Promise<void>>();
    private readonly retryDelays = new Map<string, number>();

    constructor(
        private readonly host: UpdatesHost,
        private readonly requests: ChannelRequests,
        private readonly inputs: ChannelInputs,
        private readonly watched: WatchedChannels
    ) {
        this.client = host.client;
        this.box = host.box;
    }

    start(channelId: string): void {
        const task = this.recover(channelId, this.host.generation());
        this.tasks.set(channelId, task);
        void task.finally(() => {
            if (this.tasks.get(channelId) === task) this.tasks.delete(channelId);
        });
    }

    running(channelId: string): Promise<void> | undefined {
        return this.tasks.get(channelId);
    }

    retryNow(): void {
        for (const channelId of this.retryDelays.keys()) this.box.requestChannel(channelId, false);
        this.retryDelays.clear();
    }

    stop(): void {
        this.tasks.clear();
        this.retryDelays.clear();
    }

    private async recover(channelId: string, generation: number): Promise<void> {
        const isCurrent = () => this.host.isCurrent(generation);
        const difference = new ChannelDifference(this.host, this.requests, this.inputs, this.watched, channelId);
        let outcome: Outcome;
        try {
            outcome = await difference.fetch();
        } catch (error) {
            if (!isCurrent()) return;
            outcome = await this.outcomeOf(error, channelId, isCurrent);
        }
        if (!isCurrent()) return;
        if (outcome === "drop") this.drop(channelId);
        else this.finish(channelId, outcome);
    }

    private async outcomeOf(error: unknown, channelId: string, isCurrent: () => boolean): Promise<Outcome> {
        if (error instanceof ChannelPollCancelledError || this.client.updates._suspendAuthorization(error)) return {};
        const errorMessage = (error as { errorMessage?: string })?.errorMessage ?? "";
        if (INACCESSIBLE.has(errorMessage)) {
            this.client._log.info(`Channel ${channelId} is inaccessible (${errorMessage}), dropping it`);
            return "drop";
        }
        this.client._log.warn(`updates.getChannelDifference for ${channelId} failed: ${error}`);
        if (errorMessage === "PERSISTENT_TIMESTAMP_INVALID") await this.resetPts(channelId, isCurrent);
        return { retryInMs: this.nextRetryDelay(channelId) };
    }

    private async resetPts(channelId: string, isCurrent: () => boolean): Promise<void> {
        const input = await this.inputs.find(channelId);
        if (!input || !isCurrent()) return;
        try {
            const pts = await this.requests.readPts(channelId, input);
            if (!isCurrent()) return;
            this.client._log.info(`Channel ${channelId} pts was reset to ${pts}`);
            this.box.resetChannel(channelId, pts);
            this.host.saveState();
        } catch (error) {
            if (isCurrent()) this.client._log.warn(`Cannot reset pts of channel ${channelId}: ${error}`);
        }
    }

    private finish(channelId: string, outcome: ChannelOutcome): void {
        const { box, host } = this;
        host.deliver(box.endChannelDifference(channelId, outcome));
        if (outcome.retryInMs === undefined) {
            if (box.hasChannelGap(channelId)) box.postponeChannel(channelId, Math.min(this.nextRetryDelay(channelId), MAX_GAP_PAUSE_MS));
            else this.retryDelays.delete(channelId);
        }
        host.saveState();
        host.pump();
    }

    private drop(channelId: string): void {
        this.watched.drop(channelId);
        this.inputs.delete(channelId);
        this.retryDelays.delete(channelId);
        this.requests.cancel(channelId);
        this.host.deliver(this.box.forgetChannel(channelId));
        this.host.saveState();
        this.host.pump();
    }

    private nextRetryDelay(channelId: string): number {
        const seconds = nextRetryDelaySeconds(this.retryDelays.get(channelId) ?? 0);
        this.retryDelays.set(channelId, seconds);
        const { pausedUntil = 0 } = this.requests.scheduler.state;
        return Math.max(seconds * 1000 * (0.8 + Math.random() * 0.4), pausedUntil - Date.now());
    }
}
