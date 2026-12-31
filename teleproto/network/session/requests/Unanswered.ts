import type { MsgId } from "../../mtproto/clock/MessageIds";
import type { Envelope } from "../../mtproto/packet/PacketBuilder";
import type { Fate, RequestState, Sending } from "./RequestState";

type SentRequest = RequestState & { sending: Sending };

export class Unanswered {
    private readonly byId = new Map<MsgId, SentRequest>();
    private unknown = 0;

    get size(): number {
        return this.byId.size;
    }

    get oldest(): RequestState | undefined {
        return this.byId.values().next().value;
    }

    get hasUnknown(): boolean {
        return this.unknown > 0;
    }

    get unknownIds(): MsgId[] {
        return this.where(({ fate }) => fate === "unknown").map(({ sending }) => sending.msgId);
    }

    values(): Iterable<RequestState> {
        return this.byId.values();
    }

    has(msgId: MsgId): boolean {
        return this.byId.has(msgId);
    }

    holds({ sending }: RequestState): boolean {
        return !!sending && this.byId.get(sending.msgId)?.sending === sending;
    }

    partsOf(msgId: MsgId): SentRequest[] {
        const state = this.byId.get(msgId);
        return state ? [state] : this.where(({ envelope }) => envelope.containerId === msgId && !envelope.hasArrived);
    }

    add(state: RequestState, msgId: MsgId, envelope: Envelope, now: number) {
        state.sending = { msgId, envelope, at: now, fate: "sent" };
        this.byId.set(msgId, state as SentRequest);
    }

    take(msgId: MsgId): RequestState | undefined {
        const state = this.byId.get(msgId);
        if (!state) return undefined;
        state.sending.envelope.hasArrived = true;
        return this.remove(state);
    }

    drop(state: RequestState) {
        if (this.holds(state)) this.remove(state as SentRequest);
    }

    confirm(msgId: MsgId) {
        for (const { sending } of this.partsOf(msgId)) {
            sending.envelope.hasArrived = true;
            this.setFate(sending, "received");
        }
    }

    takeRefused(msgId: MsgId): RequestState[] {
        return this.partsOf(msgId).map((state) => this.remove(state));
    }

    takeSentBefore(msgId: MsgId): RequestState[] {
        const first = this.byId.get(msgId)?.sending.envelope.containerId ?? msgId;
        return this.where(({ envelope, msgId }) => (envelope.containerId ?? msgId) < first).map((state) => this.remove(state));
    }

    takeUnconfirmed(): RequestState[] {
        return this.where(({ fate }) => fate !== "received").map((state) => this.remove(state));
    }

    takeAll(): RequestState[] {
        return [...this.byId.values()].map((state) => this.remove(state));
    }

    loseConnection() {
        for (const { sending } of this.byId.values()) if (sending.fate === "sent") this.setFate(sending, "unknown");
    }

    doubtSentBefore(time: number): boolean {
        let isAny = false;
        for (const { sending } of this.byId.values()) {
            if (sending.at >= time) break;
            if (sending.fate === "received") this.setFate(sending, "sent");
            isAny = true;
        }
        return isAny;
    }

    private where(matches: (sending: Sending) => boolean): SentRequest[] {
        return [...this.byId.values()].filter(({ sending }) => matches(sending));
    }

    private remove(state: SentRequest): RequestState {
        const removed: RequestState = state;
        if (state.sending.fate === "unknown") this.unknown--;
        this.byId.delete(state.sending.msgId);
        removed.sending = undefined;
        return removed;
    }

    private setFate(sending: Sending, fate: Fate) {
        if (sending.fate === "unknown") this.unknown--;
        if (fate === "unknown") this.unknown++;
        sending.fate = fate;
    }
}
