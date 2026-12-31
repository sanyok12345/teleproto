import bigInt from "big-integer";
import { Api } from "../../../tl";
import type { MsgId } from "../clock/MessageIds";
import type { PacketBuilder } from "./PacketBuilder";

const DELAY_MS = 30_000;
const MAX_WAITING = 100;
export const MAX_IDS_IN_MESSAGE = 8192;

export class Acknowledgements {
    dueAt = Infinity;
    private readonly waiting: MsgId[] = [];

    add(msgId: MsgId, now: number) {
        if (this.waiting[this.waiting.length - 1] === msgId) return;
        this.waiting.push(msgId);
        this.dueAt = this.waiting.length < MAX_WAITING ? Math.min(this.dueAt, now + DELAY_MS) : now;
    }

    hurry(now: number) {
        if (this.waiting.length) this.dueAt = now;
    }

    clear() {
        this.waiting.length = 0;
        this.dueAt = Infinity;
    }

    write(packet: PacketBuilder, now: number) {
        if (!this.waiting.length) return;
        const msgIds = this.waiting.splice(-MAX_IDS_IN_MESSAGE).map((msgId) => bigInt(msgId));
        packet.add([new Api.MsgsAck({ msgIds }).getBytes()]);
        this.dueAt = this.waiting.length ? now : Infinity;
    }
}
