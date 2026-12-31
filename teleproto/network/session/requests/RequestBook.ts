import { BadMessageError } from "../../../errors";
import type { Api } from "../../../tl";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import type { Envelope } from "../../mtproto/packet/PacketBuilder";
import { PostponedRequests } from "./PostponedRequests";
import { RequestQueue } from "./RequestQueue";
import type { RequestState } from "./RequestState";
import { Unanswered } from "./Unanswered";

const MAX_REJECTIONS = 5;
const REMEMBERED_CANCELLATIONS = 1000;

export class EarlierRequestGoneError extends Error {}

export class RequestBook {
    private readonly queue = new RequestQueue();
    private readonly unanswered = new Unanswered();
    private readonly postponed: PostponedRequests;
    private readonly cancelled = new Set<MsgId>();
    private unwanted: MsgId[] = [];
    private asked?: RequestState;

    constructor(onReturn: () => void) {
        this.postponed = new PostponedRequests((states) => {
            this.sendAgain(states);
            onReturn();
        });
    }

    get size(): number {
        return this.queue.size + this.unanswered.size + this.postponed.size;
    }

    get unansweredCount(): number {
        return this.unanswered.size;
    }

    get onTheirWay(): Iterable<RequestState> {
        return this.unanswered.values();
    }

    get oldest(): RequestState | undefined {
        return this.unanswered.oldest ?? this.queue.first;
    }

    get unknownIds(): MsgId[] {
        return this.unanswered.unknownIds;
    }

    get hasNext(): boolean {
        return this.asked ? !this.asked.sending : this.queue.hasNext;
    }

    get question(): RequestState | undefined {
        return this.asked;
    }

    add(state: RequestState, now: number) {
        state.waitsSince = now;
        this.queue.add(state);
    }

    ask(question: RequestState | undefined) {
        if (this.asked) this.unanswered.drop(this.asked);
        this.asked = question;
        this.settleFates();
    }

    *next(): Iterable<RequestState> {
        if (!this.asked) yield* this.queue.next();
        else if (!this.asked.sending) yield this.asked;
    }

    holdBack(state: RequestState): boolean {
        if (!state.follows.length) return false;
        const isHeld = this.unanswered.hasUnknown || state.follows.some((earlier) => this.queue.has(earlier) || this.postponed.has(earlier));
        if (isHeld) this.queue.hold(state);
        return isHeld;
    }

    idsBefore({ request, follows }: RequestState): MsgId[] {
        const earlier = follows.filter((state) => !state.isDone);
        if (earlier.every((state) => this.unanswered.holds(state))) return earlier.map(({ sending }) => sending!.msgId);
        throw new EarlierRequestGoneError(`A request that ${request.className} has to follow is not on its way`);
    }

    sent(state: RequestState, msgId: MsgId, envelope: Envelope, now: number) {
        state.waitsSince = now;
        this.unanswered.add(state, msgId, envelope, now);
        this.queue.remove(state);
    }

    fail(state: RequestState, error: unknown) {
        this.queue.remove(state);
        state.reject(error);
    }

    isOnItsWay(msgId: MsgId): boolean {
        return this.unanswered.has(msgId);
    }

    takeAnswered(msgId: MsgId): RequestState | undefined {
        const state = this.unanswered.take(msgId);
        this.settleFates();
        return state;
    }

    wasCancelled(msgId: MsgId): boolean {
        return this.cancelled.delete(msgId);
    }

    confirmed(msgId: MsgId) {
        this.unanswered.confirm(msgId);
        this.settleFates();
    }

    refused(msgId: MsgId) {
        this.sendAgain(this.unanswered.takeRefused(msgId));
    }

    rejected(msgId: MsgId, code: number) {
        for (const state of this.unanswered.partsOf(msgId)) {
            if (++state.rejections < MAX_REJECTIONS) continue;
            this.unanswered.drop(state);
            state.reject(new BadMessageError(state.request as Api.AnyRequest, code));
        }
        this.settleFates();
    }

    sessionCreated(firstMsgId: MsgId) {
        this.sendAgain(this.unanswered.takeSentBefore(firstMsgId));
    }

    postpone(state: RequestState, longestS?: number): boolean {
        return this.postponed.add(state, longestS);
    }

    isOverdue(sentBefore: number): boolean {
        return this.unanswered.doubtSentBefore(sentBefore) || this.unanswered.hasUnknown;
    }

    connectionLost() {
        this.unanswered.loseConnection();
    }

    connectionFlooded() {
        for (const state of this.unanswered.takeUnconfirmed()) if (state !== this.asked) this.postpone(state);
        this.settleFates();
    }

    startOver() {
        this.unwanted = [];
        this.sendAgain(this.unanswered.takeAll());
    }

    takeUnwanted(): MsgId[] {
        const msgIds = this.unwanted;
        this.unwanted = [];
        return msgIds;
    }

    cancel(state: RequestState, reason: unknown) {
        const msgId = this.unanswered.holds(state) ? state.sending!.msgId : undefined;
        state.cancelled = true;
        this.queue.remove(state);
        this.postponed.remove(state);
        this.unanswered.drop(state);
        if (msgId) this.giveUp(msgId);
        state.reject(reason);
        this.settleFates();
    }

    failAll(errorOf: (state: RequestState) => Error) {
        this.unwanted = [];
        const states = [...this.unanswered.takeAll(), ...this.postponed.takeAll(), ...this.queue.takeAll()];
        for (const state of states) if (state !== this.asked) state.reject(errorOf(state));
    }

    private giveUp(msgId: MsgId) {
        this.unwanted.push(msgId);
        this.cancelled.add(msgId);
        const [oldest] = this.cancelled;
        if (this.cancelled.size > REMEMBERED_CANCELLATIONS) this.cancelled.delete(oldest);
    }

    private sendAgain(states: readonly RequestState[]) {
        for (const state of states) if (state !== this.asked) this.queue.addAgain(state);
        this.settleFates();
    }

    private settleFates() {
        if (!this.unanswered.hasUnknown) this.queue.release();
    }
}
