import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { ANSWER_DEADLINE_MS } from "../retryPauses";
import type { UpdatesHost } from "../UpdatesHost";
import { ChannelPollCancelledError, ChannelScheduler } from "./ChannelScheduler";

const DIFFERENCE_LIMIT_USER = 100;
const DIFFERENCE_LIMIT_BOT = 100_000;
const MAX_PROBE_PAGES = 50;
const DEFAULT_REQUEST_INTERVAL_MS = 250;
const FLOOD_WAIT = /^FLOOD_(?:PREMIUM_)?WAIT(?:_|$)/;

interface PollTiming {
    lastPolledAt: number;
    lastDelayMs: number;
}

interface RequestOptions {
    isPoll?: boolean;
    isPaced?: boolean;
}

function isFloodWait(error: unknown): error is { seconds?: number } {
    return FLOOD_WAIT.test((error as { errorMessage?: string })?.errorMessage ?? "");
}

export class ChannelRequests {
    readonly scheduler: ChannelScheduler;
    private readonly client: TelegramClient;
    private readonly mayHurry: boolean;
    private readonly sent = new WeakSet<object>();
    private readonly timings = new Map<string, PollTiming>();

    constructor(private readonly host: UpdatesHost) {
        this.client = host.client;
        const { _channelPollRequestInterval: interval, _channelPollConcurrency: concurrency } = this.client;
        this.mayHurry = interval <= DEFAULT_REQUEST_INTERVAL_MS;
        this.scheduler = new ChannelScheduler(interval, concurrency);
    }

    async send<R extends Api.AnyRequest>(channelId: string, create: () => R, options: RequestOptions = {}): Promise<R["__response"]> {
        const generation = this.host.generation();
        for (;;) {
            const isUrgent = this.mayHurry && !options.isPaced && this.host.box.isRecovering(channelId);
            const queuedAt = Date.now();
            const ask = () => this.ask(create, generation, options.isPoll ? () => this.notePoll(channelId, queuedAt) : undefined);
            try {
                return await this.scheduler.schedule(channelId, ask, isUrgent);
            } catch (error) {
                if (!isFloodWait(error) || !this.host.isCurrent(generation)) throw error;
            }
        }
    }

    difference(channel: Api.TypeInputChannel, pts: number): Api.updates.GetChannelDifference {
        const limit = this.client._bot ? DIFFERENCE_LIMIT_BOT : DIFFERENCE_LIMIT_USER;
        const filter = new Api.ChannelMessagesFilterEmpty();
        return new Api.updates.GetChannelDifference({ channel, filter, pts: Math.max(pts, 1), limit: pts > 0 ? limit : 1, force: true });
    }

    async readPts(channelId: string, channel: Api.TypeInputChannel): Promise<number> {
        let pts = 0;
        for (let page = 0; page < MAX_PROBE_PAGES; page++) {
            const diff = await this.send(channelId, () => this.difference(channel, pts));
            if (diff instanceof Api.updates.ChannelDifferenceTooLong) {
                return diff.dialog instanceof Api.Dialog && diff.dialog.pts ? diff.dialog.pts : Math.max(pts, 1);
            }
            pts = Math.max(diff.pts, pts, 1);
            if (diff instanceof Api.updates.ChannelDifferenceEmpty || diff.final) return pts;
        }
        return pts;
    }

    timingOf(channelId: string): Partial<PollTiming> {
        return this.timings.get(channelId) ?? {};
    }

    handleFloodWait(request: object, seconds: number): boolean {
        if (!this.sent.has(request)) return false;
        if (Number.isFinite(seconds) && seconds > 0) this.scheduler.pause(seconds * 1000);
        return true;
    }

    cancel(channelId: string): void {
        this.timings.delete(channelId);
        this.scheduler.cancel(channelId);
    }

    stop(): void {
        this.scheduler.stop();
        this.timings.clear();
    }

    private notePoll(channelId: string, queuedAt: number): void {
        const now = Date.now();
        this.timings.set(channelId, { lastPolledAt: now, lastDelayMs: now - queuedAt });
    }

    private async ask<R extends Api.AnyRequest>(create: () => R, generation: number, onPoll?: () => void): Promise<R["__response"]> {
        const { updates } = this.client;
        if (!this.host.isCurrent(generation)) throw new ChannelPollCancelledError();
        if (updates.authorizationError) throw updates.authorizationError;
        const request = create();
        onPoll?.();
        this.sent.add(request);
        try {
            return await this.client.invoke(request, undefined, { timeout: ANSWER_DEADLINE_MS, maxRetryCount: onPoll ? 0 : undefined });
        } catch (error) {
            if (this.host.isCurrent(generation)) {
                updates._suspendAuthorization(error);
                if (isFloodWait(error)) this.handleFloodWait(request, error.seconds ?? 0);
            }
            throw error;
        } finally {
            this.sent.delete(request);
        }
    }
}
