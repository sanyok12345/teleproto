import bigInt from "big-integer";
import type { Buffer } from "../../../platform";
import { Api } from "../../../tl";
import type { Connection } from "../../connection/Connection";
import { PacketBuilder } from "../../mtproto/packet/PacketBuilder";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import type { WorkingKey } from "../keys/WorkingKey";
import type { DeliveryCheck } from "../requests/DeliveryCheck";
import type { RequestBook } from "../requests/RequestBook";
import { isContentRelated, requestParts } from "../requests/requestParts";
import type { RequestState } from "../requests/RequestState";
import type { SessionState } from "../SessionState";
import type { Heartbeat } from "./Heartbeat";

const MAX_REQUESTS = 1000;
const MAX_REQUEST_BYTES = 32 * 1024;
const MAX_ON_THEIR_WAY = 1024;
const SALTS_EVERY_MS = 60_000;
const FUTURE_SALTS = 64;

export interface WriterParts {
    readonly state: SessionState;
    readonly key: WorkingKey;
    readonly book: RequestBook;
    readonly delivery: DeliveryCheck;
    readonly heartbeat: Heartbeat;
}

export interface Packing {
    readonly compressFrom: number;
    header(): Buffer;
}

export class LinkWriter {
    private areRequestsAdmitted = false;
    private saltsAskedAt = -Infinity;
    private readonly packets: Buffer[] = [];
    private isSending = false;

    constructor(
        private readonly connection: Connection,
        private readonly parts: WriterParts,
        private readonly packing: Packing,
        private readonly onFailure: (error: unknown) => void
    ) {}

    admitRequests() {
        this.areRequestsAdmitted = this.hasRequests;
    }

    dueAt(now: number): number {
        const { state, delivery, heartbeat } = this.parts;
        if (!this.hasSalt(now)) return this.saltsAskedAt + SALTS_EVERY_MS;
        return this.hasRequests ? now : Math.min(state.acks.dueAt, delivery.dueAt, heartbeat.pingAt);
    }

    write(now: number) {
        while (this.dueAt(now) <= now) {
            const packet = this.compose(now);
            if (!packet) break;
            this.packets.push(packet);
        }
        this.admitRequests();
        void this.flush();
    }

    refused(now: number) {
        if (!this.hasSalt(now)) this.saltsAskedAt = -Infinity;
    }

    private async flush() {
        if (this.isSending) return;
        this.isSending = true;
        try {
            for (let packet = this.packets.shift(); packet; packet = this.packets.shift()) await this.connection.send(packet);
        } catch (error) {
            this.onFailure(error);
        }
        this.isSending = false;
    }

    private compose(now: number): Buffer | undefined {
        const { state, key, delivery, heartbeat } = this.parts;
        const serverTime = state.clock.at(now);
        const hasSalt = this.hasSalt(now);
        const packet = new PacketBuilder(state.ids, now);
        const requestCount = hasSalt && this.areRequestsAdmitted ? this.addRequests(packet, now) : 0;
        const pingId = hasSalt && heartbeat.mayPing(now) ? state.ids.next(now) : undefined;
        state.acks.write(packet, now);
        const asksForSalts = key.salts.needsMore(serverTime) && now >= this.saltsAskedAt + SALTS_EVERY_MS;
        if (asksForSalts) this.askForSalts(packet, now);
        delivery.write(packet, MAX_REQUESTS - requestCount, now);
        if (pingId) this.ping(packet, pingId, now);
        if (!packet.count) return undefined;
        const data = packet.build(key.cipher, { salt: key.salts.current(serverTime), sessionId: state.id }, this.connection.usesRandomPadding);
        if (requestCount || pingId || asksForSalts) heartbeat.asked(data.length, now);
        return data;
    }

    private addRequests(packet: PacketBuilder, now: number): number {
        const { book, key } = this.parts;
        let header: Buffer | undefined;
        const introduction = key.needsHeader(now) ? () => (header ??= this.packing.header()) : undefined;
        let bytes = 0;
        for (const state of book.next()) {
            if (packet.count >= MAX_REQUESTS || !this.hasRoom || bytes >= MAX_REQUEST_BYTES) break;
            if (!book.holdBack(state)) bytes += this.addRequest(packet, state, introduction, now);
        }
        return packet.count;
    }

    private addRequest(packet: PacketBuilder, state: RequestState, introduction: (() => Buffer) | undefined, now: number): number {
        const { book, state: session } = this.parts;
        const msgId = session.ids.next(now);
        try {
            const body = state.body(msgId, this.packing.compressFrom);
            const parts = requestParts(state, body, book.idsBefore(state), introduction);
            packet.add(parts, { isContent: isContentRelated(state.request), msgId });
            book.sent(state, msgId, packet.envelope, now);
            return body.length;
        } catch (error) {
            if (state === book.question) throw error;
            book.fail(state, error);
            return 0;
        }
    }

    private askForSalts(packet: PacketBuilder, now: number) {
        this.saltsAskedAt = now;
        packet.add([new Api.GetFutureSalts({ num: FUTURE_SALTS }).getBytes()]);
    }

    private ping(packet: PacketBuilder, pingId: MsgId, now: number) {
        const { heartbeat } = this.parts;
        const ping = new Api.PingDelayDisconnect({ pingId: bigInt(pingId), disconnectDelay: heartbeat.disconnectDelayS });
        heartbeat.pinged(packet.add([ping.getBytes()]), packet.envelope, now);
    }

    private get hasRequests(): boolean {
        return this.parts.book.hasNext && this.hasRoom;
    }

    private get hasRoom(): boolean {
        const { book } = this.parts;
        return !!book.question || book.unansweredCount < MAX_ON_THEIR_WAY;
    }

    private hasSalt(now: number): boolean {
        return this.parts.key.salts.isValid(this.parts.state.clock.at(now));
    }
}
