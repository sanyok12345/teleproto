import { ContainerSequence } from "./ContainerSequence";
import { earliest } from "./deadlines";
import { PtsSequence } from "./PtsSequence";
import type { ReceivedUpdate } from "./UpdateEnvelope";

const GAP_WAIT_MS = 700;
const SINGLE_GAP_WAIT_MS = 50;

export interface UpdateState {
    pts: number;
    qts: number;
    date: number;
    seq: number;
}

export interface DifferenceRequest {
    pts: number;
    qts: number;
    date: number;
}

export interface AccountWork {
    difference?: DifferenceRequest;
    repair?: number;
}

export interface BoxLog {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
}

const newPts = () => new PtsSequence<ReceivedUpdate>(GAP_WAIT_MS, SINGLE_GAP_WAIT_MS);
const newQts = () => new PtsSequence<ReceivedUpdate>(GAP_WAIT_MS);

export class AccountBox {
    pts = newPts();
    qts = newQts();
    readonly containers = new ContainerSequence<ReceivedUpdate>(GAP_WAIT_MS);
    private known = false;
    private needed = false;
    private differenceWanted = false;
    private isCutOff = false;
    private notBefore = 0;

    constructor(private readonly log?: BoxLog) {}

    get isKnown(): boolean {
        return this.known;
    }

    get isUpToDate(): boolean {
        return this.known && this.behindSince === undefined;
    }

    get behindSince(): number | undefined {
        return this.containers.behindSince;
    }

    get cutOffSince(): number | undefined {
        return this.isCutOff ? this.behindSince : undefined;
    }

    get isStateRequired(): boolean {
        return this.needed && !this.known;
    }

    get isFetching(): boolean {
        return this.pts.busy;
    }

    get isDifferencePlanned(): boolean {
        return this.differenceWanted || this.isFetching;
    }

    get hasGap(): boolean {
        return this.pts.pendingCount + this.qts.pendingCount + this.containers.waitingCount > 0;
    }

    get state(): UpdateState {
        const { date, seq } = this.containers;
        return { pts: this.pts.pts ?? 0, qts: this.qts.pts ?? 0, date, seq };
    }

    get differenceRequest(): DifferenceRequest {
        const { pts, qts, date } = this.state;
        return { pts, qts, date };
    }

    start(state: UpdateState): void {
        this.known = true;
        this.pts.clear();
        this.qts.clear();
        this.moveTo(state);
        this.caughtUp();
        if (this.isFetching) this.keepDate();
    }

    moveTo(state: UpdateState): boolean {
        const { pts, qts, date } = this.state;
        this.pts.set(state.pts);
        this.qts.set(state.qts);
        this.containers.set(state);
        return state.pts !== pts || state.qts !== qts || state.date !== date;
    }

    fallBehind(): void {
        if (!this.known) return;
        this.isCutOff = true;
        this.keepDate();
    }

    forget(): void {
        this.caughtUp();
        this.known = false;
        this.needed = true;
        this.pts = newPts();
        this.qts = newQts();
        this.dropPlans();
    }

    suspend(now: number): void {
        this.needed = false;
        for (const sequence of [this.pts, this.qts]) {
            sequence.clear();
            sequence.end(now);
        }
        this.dropPlans();
    }

    requestDifference(): void {
        if (!this.known) this.needed = true;
        if (!this.known || this.isFetching) return;
        this.differenceWanted = true;
        this.notBefore = 0;
    }

    postponeDifference(until: number): void {
        this.notBefore = until;
    }

    nextDeadline(): number {
        return earliest(this.differenceAt(), this.pts.repairDeadline());
    }

    takeDue(now: number): AccountWork {
        if (this.differenceAt() <= now) return { difference: this.beginDifference() };
        return earliest(this.pts.repairDeadline()) <= now ? { repair: this.pts.takeRepair() } : {};
    }

    endDifference(now: number, retryInMs?: number): ReceivedUpdate[] {
        if (retryInMs === undefined) {
            this.caughtUp();
        } else {
            this.differenceWanted = true;
            this.notBefore = now + retryInMs;
        }
        return [...this.pts.end(now), ...this.qts.end(now), ...this.containers.end(now)];
    }

    private beginDifference(): DifferenceRequest {
        if (!this.differenceWanted) this.log?.debug("Update gap was not filled in time, fetching difference");
        this.keepDate();
        this.differenceWanted = false;
        this.notBefore = 0;
        this.pts.begin();
        this.qts.begin();
        this.containers.begin();
        return this.differenceRequest;
    }

    private keepDate(): void {
        this.containers.behindSince ??= this.containers.date;
    }

    private caughtUp(): void {
        this.isCutOff = false;
        this.containers.behindSince = undefined;
    }

    private differenceAt(): number {
        const at = this.differenceWanted ? 0 : earliest(this.pts.gapDeadline(), this.qts.gapDeadline(), this.containers.gapDeadline());
        return Math.max(at, this.notBefore);
    }

    private dropPlans(): void {
        this.differenceWanted = false;
        this.notBefore = 0;
        this.containers.reset();
    }
}
