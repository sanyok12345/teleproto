import type { Logger } from "../../../extensions/Logger";
import type { Buffer } from "../../../platform";
import { toNativeBigInt } from "../../../platform/bigInt";
import { Api } from "../../../tl";
import { secondOf, timeOf, type MsgId } from "../clock/MessageIds";
import type { SaltPool } from "../clock/SaltPool";
import type { ServerClock } from "../clock/ServerClock";
import { LinkFault } from "../LinkFault";
import type { OpenRequest } from "./RpcAnswers";

const NOT_TAKEN = new Set([16, 20]);
const TIME_IS_AHEAD = 17;
const WRONG_SEQUENCE = new Set([32, 33, 34, 35]);
const RECEIVED = 4;

export interface ServiceTarget {
    isOnItsWay(msgId: MsgId): boolean;
    takeAnswered(msgId: MsgId): OpenRequest | undefined;
    takeAsked(questionId: MsgId): MsgId[] | undefined;
    onConfirmed(msgId: MsgId): void;
    onRefused(msgId: MsgId, now: number): void;
    onRejected(msgId: MsgId, code: number): void;
    onSequenceRefused(): boolean;
    onNewSession(firstMsgId: MsgId, now: number): void;
    onAnswerReady(answerId: MsgId, now: number): void;
    onPong(pingedAt: number, now: number): void;
    onKeyDestroyed(answer: unknown): void;
}

export class ServiceMessages {
    constructor(
        private readonly target: ServiceTarget,
        private readonly salts: SaltPool,
        private readonly clock: ServerClock,
        private readonly log: Logger
    ) {}

    handle(body: unknown, msgId: MsgId, now: number): void {
        const { target } = this;
        if (body instanceof Api.Pong) return this.pong(body, msgId, now);
        if (body instanceof Api.FutureSalts) return this.futureSalts(body);
        if (body instanceof Api.BadServerSalt) return this.badSalt(body, now);
        if (body instanceof Api.BadMsgNotification) return this.badMessage(body, msgId, now);
        if (body instanceof Api.MsgsAck) return body.msgIds.forEach((id) => target.onConfirmed(toNativeBigInt(id)));
        if (body instanceof Api.NewSessionCreated) return target.onNewSession(toNativeBigInt(body.firstMsgId), now);
        if (body instanceof Api.MsgsStateInfo) return this.states(target.takeAsked(toNativeBigInt(body.reqMsgId)), body.info, now);
        if (body instanceof Api.MsgsAllInfo) return this.states(body.msgIds.map(toNativeBigInt), body.info, now);
        if (body instanceof Api.MsgDetailedInfo) return this.state(toNativeBigInt(body.msgId), body.status, now, toNativeBigInt(body.answerMsgId));
        if (body instanceof Api.MsgNewDetailedInfo) return target.onAnswerReady(toNativeBigInt(body.answerMsgId), now);
        if (isKeyDestroyed(body)) return target.onKeyDestroyed(body);
        this.log.warn(`Ignoring unexpected ${(body as { className?: string } | undefined)?.className ?? typeof body}`);
    }

    private pong(pong: Api.Pong, msgId: MsgId, now: number) {
        const questionId = toNativeBigInt(pong.msgId);
        this.clock.compare(msgId, questionId, now);
        const ownPing = this.target.takeAnswered(questionId);
        if (ownPing) ownPing.resolve(pong);
        else this.target.onPong(timeOf(toNativeBigInt(pong.pingId)), now);
    }

    private futureSalts(answer: Api.FutureSalts) {
        this.salts.refill(answer.salts.map(({ validSince, validUntil, salt }) => ({ validSince, validUntil, salt: toNativeBigInt(salt) })));
        this.target.takeAnswered(toNativeBigInt(answer.reqMsgId))?.resolve(answer);
    }

    private badSalt({ badMsgId, newServerSalt }: Api.BadServerSalt, now: number) {
        this.salts.replace(toNativeBigInt(newServerSalt), this.clock.at(now));
        this.target.onRefused(toNativeBigInt(badMsgId), now);
    }

    private badMessage({ badMsgId, errorCode: code }: Api.BadMsgNotification, noticeId: MsgId, now: number) {
        const msgId = toNativeBigInt(badMsgId);
        this.log.debug(`bad_msg_notification ${code} for ${msgId}`);
        if (NOT_TAKEN.has(code)) return this.target.onRefused(msgId, now);
        let endsSession = false;
        if (code === TIME_IS_AHEAD) {
            this.clock.correct(secondOf(noticeId), now);
            endsSession = true;
        } else if (WRONG_SEQUENCE.has(code)) endsSession = this.target.onSequenceRefused();
        else this.target.onRejected(msgId, code);
        throw new LinkFault(`bad_msg_notification ${code}`, { endsSession });
    }

    private states(msgIds: MsgId[] | undefined, info: Buffer, now: number) {
        if (msgIds?.length !== info.length) throw new LinkFault("Received the states of messages nobody asked about");
        msgIds.forEach((msgId, index) => this.state(msgId, info[index], now));
    }

    private state(msgId: MsgId, status: number, now: number, answerId?: MsgId) {
        if (!this.target.isOnItsWay(msgId)) return;
        const code = status & 7;
        const isLost = code ? code < RECEIVED : !answerId;
        if (isLost) return this.target.onRefused(msgId, now);
        if (code <= RECEIVED) this.target.onConfirmed(msgId);
        if (answerId) this.target.onAnswerReady(answerId, now);
    }
}

function isKeyDestroyed(body: unknown): boolean {
    return body instanceof Api.DestroyAuthKeyOk || body instanceof Api.DestroyAuthKeyNone || body instanceof Api.DestroyAuthKeyFail;
}
