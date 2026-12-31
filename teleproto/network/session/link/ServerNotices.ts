import type { OpenRequest } from "../../mtproto/incoming/RpcAnswers";
import type { ServiceTarget } from "../../mtproto/incoming/ServiceMessages";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import { LinkFault } from "../../mtproto/LinkFault";
import { Api } from "../../../tl";
import type { SessionParts } from "../SessionParts";
import type { DeliveryCheck } from "../requests/DeliveryCheck";
import type { Heartbeat } from "./Heartbeat";
import type { LinkWriter } from "./LinkWriter";

const PATIENCE_MS = 60_000;

export interface NoticeParts extends Pick<SessionParts, "state" | "book" | "events" | "keys" | "options"> {
    readonly delivery: DeliveryCheck;
    readonly heartbeat: Heartbeat;
    readonly writer: LinkWriter;
}

export class ServerNotices implements ServiceTarget {
    private readonly openedAt = performance.now();

    constructor(private readonly parts: NoticeParts) {}

    isOnItsWay(msgId: MsgId): boolean {
        return this.parts.book.isOnItsWay(msgId);
    }

    takeAnswered(msgId: MsgId): OpenRequest | undefined {
        return this.parts.book.takeAnswered(msgId);
    }

    takeAsked(questionId: MsgId): MsgId[] | undefined {
        return this.parts.delivery.takeAsked(questionId);
    }

    onConfirmed(msgId: MsgId) {
        this.parts.book.confirmed(msgId);
    }

    onRefused(msgId: MsgId, now: number) {
        const { book, delivery, heartbeat, writer } = this.parts;
        book.refused(msgId);
        delivery.refused(msgId, now);
        heartbeat.refused(msgId);
        writer.refused(now);
    }

    onRejected(msgId: MsgId, code: number) {
        this.parts.book.rejected(msgId, code);
    }

    onSequenceRefused(): boolean {
        const { state } = this.parts;
        const isRepeated = state.wasSequenceRefused;
        state.wasSequenceRefused = true;
        return isRepeated;
    }

    onNewSession(firstMsgId: MsgId, now: number) {
        const { book, events, keys, options } = this.parts;
        keys.worked(now);
        if (options.isMainSender) events.update(new Api.UpdatesTooLong());
        book.sessionCreated(firstMsgId);
    }

    onAnswerReady(answerId: MsgId, now: number) {
        this.parts.delivery.ask("answer", answerId, now);
    }

    onPong(pingedAt: number, now: number) {
        if (now - this.openedAt < PATIENCE_MS) return;
        const { book, state } = this.parts;
        const pongDelayMs = (state.clock.at(now) - pingedAt) * 1000;
        if (book.isOverdue(now - PATIENCE_MS - pongDelayMs)) throw new LinkFault(`A request got no answer for ${PATIENCE_MS / 1000}s`);
    }

    onKeyDestroyed(answer: unknown) {
        const { book } = this.parts;
        for (const { request, sending } of [...book.onTheirWay]) if (request instanceof Api.DestroyAuthKey) book.takeAnswered(sending!.msgId)?.resolve(answer);
    }
}
