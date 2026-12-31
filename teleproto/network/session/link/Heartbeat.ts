import type { MsgId } from "../../mtproto/clock/MessageIds";
import type { Envelope } from "../../mtproto/packet/PacketBuilder";

const MIN_PATIENCE_MS = 2_000;
const PATIENCE_MARGIN_MS = 1_000;
const IDLE_SILENCE_MS = 135_000;
const IDLE_PING_MS = 60_000;
const JITTER_MS = 5_000;
const CLOSING_MARGIN_MS = 2_000;
const FIRST_ANSWER_MS = 10_000;
const SLOW_LINE_BYTES_PER_MS = 7;

export type Pace = "idle" | "busy" | "active";

export interface HeartbeatOptions {
    pace: Pace;
    roundTripMs?: number;
    isDoubtful?: boolean;
}

interface Ping {
    readonly msgId: MsgId;
    readonly envelope: Envelope;
}

export class Heartbeat {
    hasAnswered = false;
    private readonly jitter = Math.random() * JITTER_MS;
    private readonly isDoubtful: boolean;
    private pace: Pace;
    private roundTripMs: number;
    private ping?: Ping;
    private pingedAt = -Infinity;
    private askedAt = -Infinity;
    private packetAt: number;
    private bytesAt: number;
    private markedAt: number;
    private sendingUntil = -Infinity;

    constructor({ pace, roundTripMs = 0, isDoubtful = false }: HeartbeatOptions, private readonly startedAt: number) {
        this.pace = pace;
        this.roundTripMs = roundTripMs;
        this.isDoubtful = isDoubtful;
        this.packetAt = this.bytesAt = this.markedAt = startedAt;
    }

    get lastByteAt(): number {
        return this.bytesAt;
    }

    get pingAt(): number {
        return this.pingedAt + (this.pace === "idle" ? IDLE_PING_MS + this.jitter : this.patience);
    }

    mayPing(now: number): boolean {
        return now - this.pingedAt > (this.pace === "idle" ? IDLE_PING_MS / 2 + this.jitter : this.patience / 2);
    }

    get deadAt(): number {
        const silentUntil = Math.min(this.packetAt + this.packetLimit, this.bytesAt + this.bytesLimit);
        const isUnproven = this.isDoubtful && !this.hasAnswered;
        return Math.max(isUnproven ? this.startedAt + FIRST_ANSWER_MS : silentUntil, this.sendingUntil);
    }

    get isWaiting(): boolean {
        return this.askedAt > this.packetAt;
    }

    get disconnectDelayS(): number {
        return Math.floor((this.packetLimit + CLOSING_MARGIN_MS) / 1000);
    }

    pinged(msgId: MsgId, envelope: Envelope, now: number) {
        this.ping = { msgId, envelope };
        this.pingedAt = now;
    }

    refused(msgId: MsgId) {
        if (this.ping?.msgId === msgId || this.ping?.envelope.containerId === msgId) this.pingedAt = -Infinity;
    }

    asked(bytes: number, now: number) {
        this.askedAt = now;
        this.sendingUntil = Math.max(this.sendingUntil, now + bytes / SLOW_LINE_BYTES_PER_MS);
    }

    bytesArrived(at: number) {
        if (at > this.markedAt) this.bytesAt = Math.max(this.bytesAt, at);
    }

    packetArrived(now: number) {
        if (this.isDoubtful && !this.hasAnswered) this.roundTripMs = now - this.startedAt;
        this.hasAnswered = true;
        this.packetAt = this.bytesAt = now;
    }

    setPace(pace: Pace, now: number) {
        if (pace === this.pace) return;
        this.pace = pace;
        if (pace !== "idle") return this.demandAnswer(now);
        this.pingedAt = -Infinity;
        this.packetAt = this.bytesAt = this.markedAt = now;
    }

    heldUp(now: number) {
        this.pace = "idle";
        this.demandAnswer(now);
    }

    private demandAnswer(now: number) {
        const earliest = this.hasAnswered ? -Infinity : this.startedAt;
        this.pingedAt = -Infinity;
        this.markedAt = now;
        this.packetAt = Math.max(earliest, now - this.packetLimit + this.patience);
        this.bytesAt = Math.max(earliest, now - this.bytesLimit + this.patience);
    }

    private get patience(): number {
        return Math.max(MIN_PATIENCE_MS, this.roundTripMs * 1.5 + PATIENCE_MARGIN_MS);
    }

    private get packetLimit(): number {
        return this.pace === "active" ? this.patience * 2.5 : IDLE_SILENCE_MS + this.jitter;
    }

    private get bytesLimit(): number {
        return this.pace === "idle" ? IDLE_SILENCE_MS + this.jitter : this.patience * 3.5;
    }
}
