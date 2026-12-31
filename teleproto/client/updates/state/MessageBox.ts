import type { StoredUpdateState } from "../../../sessions/Session";
import { Api } from "../../../tl";
import { steadyNow } from "../steadyClock";
import { AccountBox, type AccountWork, type BoxLog, type UpdateState } from "./AccountBox";
import { ChannelBoxes } from "./ChannelBoxes";
import { EarlyUpdates } from "./EarlyUpdates";
import { ListedChannels } from "./ListedChannels";
import { MissedUpdates, type DifferenceResult } from "./MissedUpdates";
import { storedStateOf } from "./storedState";
import type { UpdateEnvelope, UpdateOrigin } from "./UpdateEnvelope";
import { isStateful } from "./updateKinds";
import { UpdateRouter } from "./UpdateRouter";

export type { BoxLog, DifferenceRequest, UpdateState } from "./AccountBox";
export type { ChannelOutcome } from "./ChannelBox";
export type { ChannelBackfill } from "./channelDifference";
export type { DifferenceResult } from "./MissedUpdates";
export type { UpdateOrigin } from "./UpdateEnvelope";

export interface BoxWork extends AccountWork {
    channels: string[];
}

export interface MessageBoxOptions {
    now?: () => number;
    log?: BoxLog;
}

export class MessageBox extends ChannelBoxes {
    private readonly account: AccountBox;
    private readonly router: UpdateRouter;
    private readonly missed: MissedUpdates;
    private readonly early = new EarlyUpdates();
    private readonly listed = new ListedChannels();

    constructor(options: MessageBoxOptions = {}) {
        super(options.now ?? steadyNow, options.log);
        this.account = new AccountBox(this.log);
        this.router = new UpdateRouter(this.account, this, this.now, this.log);
        this.missed = new MissedUpdates(this.account, this.router, this.outbox, this.log);
    }

    get state(): UpdateState | undefined {
        return this.account.isKnown ? this.account.state : undefined;
    }

    get stateRequired(): boolean {
        return this.account.isStateRequired;
    }

    get differenceRunning(): boolean {
        return this.account.isFetching;
    }

    get isDifferencePlanned(): boolean {
        return this.account.isDifferencePlanned;
    }

    get hasGap(): boolean {
        return this.account.hasGap;
    }

    setState(state: UpdateState): UpdateEnvelope[] {
        const { account, early, router } = this;
        const start = early.positionBefore(state);
        account.start(start);
        const updates = this.outbox.emit(early.takeAll().flatMap(([input, origin]) => router.route(input, origin)));
        const { pts, qts } = account.state;
        if (pts < state.pts || qts < state.qts) account.requestDifference();
        this.startListed();
        return updates;
    }

    startChannels(dialogs: Api.TypeDialog[]): boolean {
        this.listed.add(dialogs);
        return this.startListed();
    }

    snapshot(): StoredUpdateState | undefined {
        return this.state && storedStateOf(this.state, this.boxes);
    }

    dropState(): void {
        this.account.forget();
    }

    suspend(): void {
        super.suspend();
        this.early.takeAll();
        this.account.suspend(this.now());
    }

    reset(): void {
        super.reset();
        this.listed.clear();
        this.account.forget();
        this.suspend();
    }

    process(input: Api.TypeUpdates | Api.TypeUpdate, origin: UpdateOrigin = {}): UpdateEnvelope[] {
        if (this.account.isKnown || !isStateful(input)) return this.outbox.emit(this.router.route(input, origin));
        if (input instanceof Api.UpdatesTooLong) return [];
        this.early.add(input, origin);
        this.account.requestDifference();
        return [];
    }

    applyAffected(pts: number, count: number, channelId?: string): UpdateEnvelope[] {
        return this.account.isKnown ? this.outbox.emit(this.router.applyOwn(pts, count, channelId)) : [];
    }

    filter(envelopes: UpdateEnvelope[]): UpdateEnvelope[] {
        return this.outbox.emit(envelopes.map((envelope) => ({ ...envelope, noDispatch: false })));
    }

    remember(message: Api.TypeMessage): boolean {
        return this.outbox.remember(message);
    }

    fallBehind(): void {
        this.account.fallBehind();
    }

    requestDifference(): void {
        this.account.requestDifference();
    }

    postponeDifference(ms: number): void {
        this.account.postponeDifference(this.now() + ms);
    }

    applyDifference(diff: Api.updates.TypeDifference): DifferenceResult {
        return this.missed.apply(diff);
    }

    skipTo(state: UpdateState): UpdateEnvelope[] {
        return this.missed.skipTo(state);
    }

    endDifference(retryInMs?: number): UpdateEnvelope[] {
        if (!this.account.isFetching) return [];
        const updates = this.outbox.emit(this.account.endDifference(this.now(), retryInMs));
        this.startListed();
        return updates;
    }

    applyRepair(pts: number, diff: Api.updates.TypeDifference): UpdateEnvelope[] {
        return this.missed.repair(pts, diff, this.now());
    }

    takeDue(): BoxWork {
        const now = this.now();
        return { ...this.account.takeDue(now), channels: this.deadlines.takeDue(now) };
    }

    nextDeadline(): number | undefined {
        const next = Math.min(this.account.nextDeadline(), this.deadlines.next());
        return next === Infinity ? undefined : next;
    }

    private startListed(): boolean {
        return this.account.isUpToDate && this.listed.start(this);
    }
}
