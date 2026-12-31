import { InvalidBufferError, SecurityError } from "../../../errors";
import { Alarm } from "../../../extensions/Alarm";
import Deferred from "../../../extensions/Deferred";
import { timers, type Buffer } from "../../../platform";
import { lastBytesAt } from "../../transport/socket/types";
import type { OpenConnection } from "../connecting/Route";
import { DeliveryCheck } from "../requests/DeliveryCheck";
import type { SessionParts } from "../SessionParts";
import { Heartbeat } from "./Heartbeat";
import { reasonOf, type LinkClose, type LinkCloseReason } from "./LinkClose";
import { LinkReader } from "./LinkReader";
import { LinkWriter, type Packing } from "./LinkWriter";
import { ServerNotices } from "./ServerNotices";

const HELD_UP_MS = 5_000;

export interface LinkOptions {
    readonly isAfterFailure: boolean;
    readonly packing: Packing;
    lookAfter(now: number): number;
}

export class SessionLink {
    readonly answered = new Deferred<void>();
    private readonly closing = new Deferred<LinkClose>();
    private readonly delivery = new DeliveryCheck();
    private readonly heartbeat: Heartbeat;
    private readonly writer: LinkWriter;
    private readonly reader: LinkReader;
    private readonly alarm = new Alarm((lateMs) => this.turn(lateMs));
    private stopWatching = () => {};
    private isOver = false;

    constructor(
        readonly open: OpenConnection,
        private readonly parts: SessionParts,
        private readonly options: LinkOptions
    ) {
        const { connection, roundTripMs } = open;
        const now = performance.now();
        const isDoubtful = options.isAfterFailure && roundTripMs === undefined;
        this.heartbeat = new Heartbeat({ pace: parts.activity.pace(now, -Infinity), roundTripMs, isDoubtful }, now);
        const own = { ...parts, key: parts.keys.activate(), delivery: this.delivery, heartbeat: this.heartbeat };
        this.writer = new LinkWriter(connection, own, options.packing, (error) => this.close("lost", error));
        const notices = new ServerNotices({ ...own, writer: this.writer });
        this.reader = new LinkReader({ ...own, close: (reason, error) => this.close(reason, error) }, notices, (at) => this.packetArrived(at));
    }

    get closed(): Promise<LinkClose> {
        return this.closing.promise;
    }

    get isClosed(): boolean {
        return this.isOver;
    }

    get hasAnswered(): boolean {
        return this.heartbeat.hasAnswered;
    }

    start() {
        const now = performance.now();
        for (const msgId of this.parts.book.unknownIds) this.delivery.ask("state", msgId, now);
        this.stopWatching = timers.onWakeUp(() => this.turn(Infinity));
        this.takeIn(now);
        void this.read();
        this.turn(0);
    }

    wake() {
        this.safely((now) => {
            this.takeIn(now);
            this.alarm.ringBy(now);
        });
    }

    close(reason: LinkCloseReason, error?: unknown) {
        if (this.isOver) return;
        this.isOver = true;
        this.alarm.stop();
        this.stopWatching();
        this.open.connection.disconnect().catch(() => {});
        this.closing.resolve({ reason, error });
    }

    private async read() {
        try {
            for (;;) {
                const packet = await this.open.connection.recv();
                if (this.isOver) return;
                this.receive(packet);
            }
        } catch (error) {
            this.close(reasonOf(error), error);
        }
    }

    private receive(packet: Buffer) {
        const now = performance.now();
        try {
            this.reader.receive(packet, now);
        } catch (error) {
            if (error instanceof SecurityError || error instanceof InvalidBufferError) throw error;
            this.parts.events.failed("A message could not be handled", error);
        }
        this.schedule(now);
    }

    private packetArrived(now: number) {
        this.heartbeat.packetArrived(now);
        this.open.health.worked();
        this.parts.events.packetArrived();
        this.answered.resolve();
    }

    private turn(lateMs: number) {
        this.safely((now) => {
            this.judgeSilence(now, lateMs);
            if (this.isOver) return;
            this.writer.write(now);
            this.schedule(now, this.options.lookAfter(now));
        });
    }

    private safely(task: (now: number) => void) {
        if (this.isOver) return;
        try {
            task(performance.now());
        } catch (error) {
            this.close("lost", error);
        }
    }

    private judgeSilence(now: number, lateMs: number) {
        const { heartbeat, parts: { activity }, open: { connection } } = this;
        const wasHeldUp = lateMs > HELD_UP_MS;
        heartbeat.bytesArrived(lastBytesAt(connection.socket, now));
        if (!wasHeldUp) heartbeat.setPace(activity.pace(now, heartbeat.lastByteAt), now);
        const isSilent = now >= heartbeat.deadAt && (!wasHeldUp || heartbeat.isWaiting);
        if (isSilent) return this.close("lost", new Error("The server did not answer in time"));
        if (!wasHeldUp) return;
        activity.calmDown(now);
        heartbeat.heldUp(now);
    }

    private takeIn(now: number) {
        for (const msgId of this.parts.book.takeUnwanted()) this.delivery.dropAnswer(msgId, now);
        this.writer.admitRequests();
    }

    private schedule(now: number, lookAgainAt = Infinity) {
        if (this.isOver) return;
        const { writer, heartbeat, parts: { activity } } = this;
        this.alarm.ringBy(Math.min(writer.dueAt(now), heartbeat.deadAt, activity.nextLookAt(now, heartbeat.lastByteAt), lookAgainAt));
    }
}
