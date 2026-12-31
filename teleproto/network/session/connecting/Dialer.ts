import { Alarm } from "../../../extensions/Alarm";
import { withTimeout } from "../../../extensions/withTimeout";
import type { Connection } from "../../connection/Connection";
import { measureRoundTrip } from "../../mtproto/keyExchange/measureRoundTrip";
import { reasonOf } from "../link/LinkClose";
import { SessionStopped } from "../SessionStopped";
import type { AttemptLimits } from "./AttemptLimits";
import type { Candidate, Health, OpenConnection, Route } from "./Route";

const MAX_CHECKS = 3;
const CHECK_MS = 10_000;
const SPARE_MS = 10_000;

interface Waiter {
    readonly isLast: boolean;
    resolve(open: OpenConnection): void;
    reject(error: unknown): void;
}

interface Spare {
    readonly open: OpenConnection;
    readonly until: number;
}

export interface DialerOptions {
    readonly route: Route;
    readonly limits: AttemptLimits;
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
    isNeeded(): boolean;
}

export class Dialer {
    private readonly owned = new Set<Connection>();
    private readonly alarm = new Alarm(() => this.work(), true);
    private readonly waiting: Waiter[] = [];
    private spares: Spare[] = [];
    private attempts = 0;
    private readonly checked = new Set<Health>();
    private failedAt = -Infinity;

    constructor(private readonly options: DialerOptions) {}

    dial(isLast: boolean): Promise<OpenConnection> {
        return new Promise((resolve, reject) => {
            this.waiting.push({ isLast, resolve, reject });
            this.work();
        });
    }

    keep(open: OpenConnection) {
        this.spares.push({ open, until: performance.now() + SPARE_MS });
        this.work();
    }

    blame({ health }: Candidate, error: unknown) {
        if (this.options.signal.aborted) return;
        const reason = reasonOf(error);
        if (!(error as { proxyFailed?: boolean } | undefined)?.proxyFailed) health.failed(reason === "bad-key" || reason === "flood");
        if (reason === "flood") this.options.limits.flooded();
        if (reason === "lost") this.dropSpares(({ open }) => open.health === health);
    }

    async drop({ connection }: Candidate): Promise<void> {
        if (this.owned.delete(connection)) await connection.disconnect().catch(() => {});
    }

    work() {
        try {
            if (this.options.signal.aborted) void this.close();
            else this.proceed(performance.now());
        } catch (error) {
            this.failWaiting(new SessionStopped(error as Error, "disconnected", true));
        }
    }

    async close(): Promise<void> {
        const connections = [...this.owned];
        this.alarm.stop();
        this.owned.clear();
        this.failWaiting(this.options.signal.reason);
        await Promise.all(connections.map((connection) => connection.disconnect().catch(() => {})));
    }

    private proceed(now: number) {
        const { limits, isNeeded } = this.options;
        this.dropSpares(({ open, until }) => until <= now || open.connection.isConnected?.() === false);
        while (this.waiting.length && this.spares.length) this.waiting.shift()!.resolve(this.spares.pop()!.open);
        limits.setNeeded(isNeeded());
        while (this.isShort) {
            const pauseMs = limits.pause(now);
            if (pauseMs > 0) return this.alarm.ringBy(now + pauseMs);
            if (!this.start(now)) break;
        }
        if (this.spares.length) this.alarm.ringBy(this.spares[0].until);
    }

    private get isShort(): boolean {
        if (!this.waiting.length) return false;
        const isChecking = this.checked.size > 0 && !this.options.route.isProxied;
        return isChecking ? this.checked.size < MAX_CHECKS : this.attempts < this.waiting.length;
    }

    private start(now: number): boolean {
        const { route, limits } = this.options;
        const candidate = route.next(!this.attempts && this.waiting.some(({ isLast }) => isLast));
        if (this.checked.has(candidate.health)) return false;
        limits.attempt(now);
        const isChecked = candidate.needsCheck || (this.checked.size > 0 && !route.isProxied);
        if (isChecked) candidate.health.checking();
        else if (candidate.isDirect) limits.connected();
        void this.attempt(candidate, isChecked, now);
        return true;
    }

    private async attempt(candidate: Candidate, isChecked: boolean, startedAt: number) {
        this.owned.add(candidate.connection);
        this.attempts++;
        if (isChecked) this.checked.add(candidate.health);
        try {
            const open = await this.open(candidate, isChecked);
            this.options.limits.connected();
            this.spares.push({ open, until: performance.now() + SPARE_MS });
        } catch (error) {
            this.failed(candidate, error, startedAt);
        }
        this.attempts--;
        this.checked.delete(candidate.health);
        if (isChecked) candidate.health.checked();
        this.work();
    }

    private async open(candidate: Candidate, isChecked: boolean): Promise<OpenConnection> {
        const { connection, health } = candidate;
        const { timeoutMs, signal } = this.options;
        await withTimeout(connection.connect(), timeoutMs, `Connection to ${connection} timed out after ${timeoutMs / 1000}s`, signal);
        if (!isChecked) return candidate;
        const roundTripMs = await withTimeout(measureRoundTrip(connection), CHECK_MS, `${connection} did not answer within ${CHECK_MS / 1000}s`, signal);
        health.worked();
        return { ...candidate, roundTripMs };
    }

    private failed(candidate: Candidate, error: unknown, startedAt: number) {
        this.blame(candidate, error);
        void this.drop(candidate);
        if (startedAt < this.failedAt) return;
        this.failedAt = performance.now();
        this.failWaiting(error);
    }

    private failWaiting(error: unknown) {
        for (const { reject } of this.waiting.splice(0)) reject(error);
    }

    private dropSpares(isUseless: (spare: Spare) => boolean) {
        for (const spare of this.spares) if (isUseless(spare)) void this.drop(spare.open);
        this.spares = this.spares.filter((spare) => !isUseless(spare));
    }
}
