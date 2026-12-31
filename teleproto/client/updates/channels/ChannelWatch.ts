import { Api } from "../../../tl";
import type { EntityLike } from "../../../define";
import { events } from "../../../platform";
import type { TelegramClient } from "../../TelegramClient";

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 64_000;
const FINAL_ERRORS = new Set(["CHANNEL_PRIVATE", "CHANNEL_INVALID", "USERNAME_INVALID", "USERNAME_NOT_OCCUPIED", "PEER_ID_INVALID"]);

function mayPass(error: unknown): boolean {
    const isWrongArgument = error instanceof TypeError || error instanceof RangeError;
    return !isWrongArgument && !FINAL_ERRORS.has((error as { errorMessage?: string }).errorMessage ?? "");
}

function newController(): AbortController {
    const controller = new AbortController();
    events.setMaxListeners(0, controller.signal);
    return controller;
}

export class ChannelWatch {
    private readonly channels = new Set<string>();
    private controller = newController();
    private subscribing?: Promise<void>;
    private retryTimer?: ReturnType<typeof setTimeout>;
    private retryDelay = MIN_RETRY_MS;

    constructor(
        private readonly client: TelegramClient,
        private readonly chats: EntityLike[],
        private readonly backfill: number,
        private readonly report: (error: Error) => Promise<void>
    ) {}

    async start(): Promise<void> {
        const { client, controller } = this;
        if (controller.signal.aborted || this.subscribing || client.updates.authorizationError || !client.updateManager.isRunning) return;
        const task = this.subscribe(controller.signal);
        this.subscribing = task;
        try {
            await task;
        } catch (error) {
            client._log.error(`Error arming channel watch: ${error}`);
        } finally {
            if (this.subscribing === task) this.subscribing = undefined;
        }
    }

    pause(): void {
        this.stop();
        this.controller = newController();
        this.subscribing = undefined;
    }

    resume(watched: Set<string>): void {
        for (const channelId of this.channels) if (!watched.has(channelId)) this.channels.delete(channelId);
        this.cancelRetry();
        if (this.channels.size < this.chats.length) void this.start();
    }

    stop(): void {
        this.controller.abort();
        this.cancelRetry();
        this.channels.clear();
    }

    private async subscribe(signal: AbortSignal): Promise<void> {
        await this.client._connectedDeferred.promise;
        if (signal.aborted || !this.client.updateManager.isRunning) return;
        const failures: unknown[] = [];
        const fail = async (error: unknown) => {
            if (signal.aborted || this.client.updates._suspendAuthorization(error)) return;
            failures.push(error);
            await this.report(error as Error);
        };
        const channels = await this.findChannels(signal, fail);
        await Promise.all(channels.map((channel) => this.watchChannel(channel, signal).catch(fail)));
        if (!signal.aborted && failures.some(mayPass)) this.retryLater();
        else this.retryDelay = MIN_RETRY_MS;
    }

    private async findChannels(signal: AbortSignal, fail: (error: unknown) => Promise<void>): Promise<Api.InputPeerChannel[]> {
        const found = new Map<string, Api.InputPeerChannel>();
        for (const chat of this.chats) {
            if (signal.aborted) return [];
            try {
                const peer = await this.client.getInputEntity(chat);
                if (peer instanceof Api.InputPeerChannel && !found.has(String(peer.channelId))) found.set(String(peer.channelId), peer);
            } catch (error) {
                await fail(error);
            }
        }
        if (signal.aborted) return [];
        return [...found].flatMap(([id, peer]) => (this.channels.has(id) ? [] : peer));
    }

    private async watchChannel({ channelId, accessHash }: Api.InputPeerChannel, signal: AbortSignal): Promise<void> {
        const id = channelId.toString();
        const input = new Api.InputChannel({ channelId, accessHash });
        await this.client.updateManager.watchChannel(id, input, signal, { backfill: this.backfill });
        if (!signal.aborted) this.channels.add(id);
    }

    private retryLater(): void {
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            void this.start();
        }, this.retryDelay);
        this.retryTimer.unref?.();
        this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
    }

    private cancelRetry(): void {
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    }
}
