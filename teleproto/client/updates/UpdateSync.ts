import type { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { ChannelUpdates, type ChannelPollingState } from "./channels/ChannelUpdates";
import { ANSWER_DEADLINE_MS } from "./retryPauses";
import { AccountDifference } from "./state/AccountDifference";
import { MessageBox } from "./state/MessageBox";
import { QuietCheck } from "./state/QuietCheck";
import { StateLoader } from "./state/StateLoader";
import { StateSaver } from "./state/StateSaver";
import type { UpdateEnvelope } from "./state/UpdateEnvelope";
import { steadyNow } from "./steadyClock";

export class UpdateSync {
    generation = 0;
    wasSignedIn = false;
    protected readonly box: MessageBox;
    protected readonly saver: StateSaver;
    protected readonly channels: ChannelUpdates;
    protected readonly quiet: QuietCheck;
    private readonly difference: AccountDifference;
    private readonly loader: StateLoader;
    private timer?: NodeJS.Timeout;
    private running = false;

    constructor(readonly client: TelegramClient) {
        this.box = new MessageBox({
            log: {
                debug: (message) => client._log.debug(message),
                info: (message) => client._log.info(message),
                warn: (message) => client._log.warn(message),
            },
        });
        this.saver = new StateSaver(client, this.box);
        const host = {
            client,
            box: this.box,
            generation: () => this.generation,
            isCurrent: (generation: number) => this.isCurrent(generation),
            ask: <R extends Api.AnyRequest>(request: R) => this.ask(request),
            markActive: () => this.markActive(),
            startOver: () => this.startOver(),
            deliver: (envelopes: UpdateEnvelope[]) => this.deliver(envelopes),
            saveEntities: (tlo: unknown) => this.saveEntities(tlo),
            saveState: () => this.saveState(),
            pump: () => this.pump(),
        };
        this.channels = new ChannelUpdates(host);
        this.difference = new AccountDifference(host);
        this.loader = new StateLoader(host, this.difference);
        this.quiet = new QuietCheck(host, this.difference);
    }

    get isRunning(): boolean {
        return this.running;
    }

    get isActive(): boolean {
        return this.running && !this.quiet.isQuiet;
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
        this.saver.save();
        this.running = false;
        this.generation++;
        this.channels.stop();
        this.client.updates._pause();
        this.loader.stop();
        this.difference.stop();
        clearTimeout(this.timer);
        this.timer = undefined;
        this.box.suspend();
    }

    isCurrent(generation: number): boolean {
        return this.running && this.generation === generation;
    }

    async catchUp(): Promise<void> {
        const { generation } = this;
        if (!this.isCurrent(generation) || this.client.updates.authorizationError) return;
        this.channels.retryNow();
        try {
            if (!this.box.state) await this.ensureState();
            else await this.difference.fetchNow();
        } catch (e) {
            if (!this.isCurrent(generation) || this.client.updates._suspendAuthorization(e)) return;
            this.client._log.error(`Error during catch up: ${e}`);
        }
    }

    catchUpLater(): void {
        if (!this.running || this.client.updates.authorizationError) return;
        if (this.box.state) this.difference.fetchLater();
        else void this.ensureState();
    }

    whenCaughtUp(): Promise<void> {
        return this.difference.whenIdle();
    }

    ensureState(): Promise<void> {
        return this.loader.load();
    }

    requestDifference(): void {
        if (!this.box.state) return void this.ensureState();
        this.box.requestDifference();
        this.pump();
    }

    async saveEntities(tlo: unknown): Promise<void> {
        try {
            await this.client.session.processEntities(tlo);
        } catch (e) {
            this.client._log.warn(`session.processEntities failed: ${e}`);
        }
    }

    saveState(): void {
        this.saver.saveSoon();
    }

    protected markActive(): void {
        this.quiet.end();
    }

    protected forgetState(): void {
        this.box.dropState();
        this.saver.forget();
    }

    protected requireState(): void {
        if (this.box.stateRequired && !this.loader.isWaiting) void this.ensureState();
    }

    protected deliver(envelopes: UpdateEnvelope[]): void {
        if (!this.running) return;
        for (const { update, peers, missed } of envelopes) {
            (update as unknown as { _entities: Map<string, unknown> })._entities = peers;
            if (missed) Object.defineProperty(update, "missed", { value: true, configurable: true });
            this.client._updateDispatcher.dispatch(update).catch((e) => this.client._log.error(`Error dispatching update: ${e}`));
        }
    }

    protected pump(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.running || this.client.updates.authorizationError) return;
        const work = this.box.takeDue();
        if (work.difference) this.difference.start(work.difference);
        if (work.repair !== undefined) void this.difference.repair(work.repair);
        for (const channelId of work.channels) this.channels.fetch(channelId);
        const at = this.box.nextDeadline();
        if (at === undefined) return;
        this.timer = setTimeout(() => this.pump(), Math.max(0, at - steadyNow()));
        this.timer.unref?.();
    }

    private async ask<R extends Api.AnyRequest>(request: R): Promise<R["__response"]> {
        const answer = await this.client.invoke(request, undefined, { timeout: ANSWER_DEADLINE_MS });
        this.wasSignedIn = true;
        return answer;
    }

    private startOver(): void {
        this.client._log.warn("Saved update state is invalid, reinitializing it");
        this.forgetState();
        void this.ensureState();
    }
}
