import { UpdateConnectionState } from "../../network";
import type { EntityMap } from "../../peers/entityMap";
import { Api } from "../../tl";
import { learnSelf } from "../rememberSelf";
import type { UpdateState } from "./state/MessageBox";
import { isSequenced, updatesOf } from "./state/updateKinds";
import { UpdateSync } from "./UpdateSync";

export type { ChannelPollingState } from "./channels/ChannelUpdates";
export type { UpdateState } from "./state/MessageBox";

export interface DispatchPayload {
    others: Api.TypeUpdate[] | null;
    entities?: EntityMap;
    missed?: boolean;
}

function changesConfig(update: Api.TypeUpdate): boolean {
    return update instanceof Api.UpdateConfig || (update instanceof Api.UpdateDcOptions && update.dcOptions.length > 0);
}

export class UpdateManager extends UpdateSync {
    get state(): UpdateState | undefined {
        return this.box.state;
    }

    set state(value: UpdateState | undefined) {
        if (value) this.refreshFromState(value);
        else this.box.dropState();
    }

    get lastUpdateTime(): number {
        return this.quiet.lastUpdateTime;
    }

    set lastUpdateTime(value: number) {
        this.quiet.lastUpdateTime = value;
    }

    refreshFromState(state: UpdateState): void {
        this.deliver(this.box.setState(state));
        this.saveState();
        this.pump();
    }

    reset(): void {
        this.client.updates._pause();
        this.box.reset();
        this.lastUpdateTime = 0;
        this.wasSignedIn = false;
        this.channels.reset();
        this.saver.forget();
    }

    receive(update: Api.TypeUpdate | Api.TypeUpdates | UpdateConnectionState | number): void {
        const { client } = this;
        try {
            if (typeof update === "number" || update instanceof UpdateConnectionState) return this.receiveState(update);
            if (updatesOf(update).some(changesConfig)) void client._reloadConfig();
            this.onUpdates(update);
        } catch (e) {
            client._log.error(`Error handling update: ${e}`);
        }
    }

    onUpdates(update: Api.TypeUpdate | Api.TypeUpdates, noDispatch = false, request?: unknown): void {
        if (!this.isRunning) return;
        try {
            if (request === undefined && !this.client.updates.authorizationError) this.markActive();
            if (updatesOf(update).some((item) => item instanceof Api.UpdatePtsChanged)) this.forgetState();
            if (request === undefined) {
                this.client._entityCache.add(update as never);
                learnSelf(this.client, update);
                void this.saveEntities(update);
            }
            this.deliver(this.box.process(update, { noDispatch, request }));
            const isPassing = update instanceof Api.UpdateShort && !isSequenced(update.update);
            if (isPassing) this.requireState();
            else this.settle();
        } catch (e) {
            this.client._log.error(`Error in onUpdates: ${e}`);
        }
    }

    applyAffected(pts: number, ptsCount: number, channelId?: string): void {
        if (!this.isRunning || !this.box.state) return;
        this.deliver(this.box.applyAffected(pts, ptsCount, channelId));
        this.settle();
    }

    dispatch(update: Api.TypeUpdate, payload: DispatchPayload): void {
        if (!this.isRunning) return;
        this.deliver(this.box.filter([{ update, peers: payload.entities ?? new Map(), missed: payload.missed === true }]));
    }

    startChannels(dialogs: Api.TypeDialog[]): void {
        if (this.isRunning && this.box.startChannels(dialogs)) this.saveState();
    }

    isStale(): boolean {
        return this.quiet.isDue();
    }

    recoverIfStale(): Promise<void> {
        return this.quiet.run();
    }

    channelPts(channelId: string): number | undefined {
        return this.box.channelPts(channelId);
    }

    remember(message: Api.TypeMessage): void {
        this.box.remember(message);
    }

    watchChannel(
        channelId: string,
        inputChannel: Api.TypeInputChannel,
        signal?: AbortSignal,
        options: { backfill?: number } = {}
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

    private receiveState(update: UpdateConnectionState | number): void {
        if (typeof update === "number" && ![-1, 0, 1].includes(update)) return;
        const state = typeof update === "number" ? new UpdateConnectionState(update) : update;
        if (state.state !== UpdateConnectionState.connected) this.box.fallBehind();
        const { _log, _updateDispatcher } = this.client;
        _updateDispatcher.dispatch(state).catch((e) => _log.error(`Error dispatching connection state: ${e}`));
    }

    private settle(): void {
        this.requireState();
        this.saveState();
        this.pump();
    }
}
