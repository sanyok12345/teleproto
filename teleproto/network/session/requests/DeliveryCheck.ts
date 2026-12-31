import bigInt from "big-integer";
import { Api } from "../../../tl";
import type { MsgId } from "../../mtproto/clock/MessageIds";
import { MAX_IDS_IN_MESSAGE } from "../../mtproto/packet/Acknowledgements";
import type { Envelope, PacketBuilder } from "../../mtproto/packet/PacketBuilder";

type Subject = "state" | "answer";

const QUESTION_DELAY_MS: Record<Subject, number> = { state: 0, answer: 1 };
const CANCELLATION_DELAY_MS = 1;
const REMEMBERED = 100;

interface Question {
    readonly subject: Subject;
    readonly about: MsgId[];
    readonly msgId: MsgId;
    readonly envelope: Envelope;
}

export class DeliveryCheck {
    dueAt = Infinity;
    private readonly toAsk: Record<Subject, MsgId[]> = { state: [], answer: [] };
    private readonly unwanted: MsgId[] = [];
    private asked: Question[] = [];

    ask(subject: Subject, msgId: MsgId, now: number) {
        this.toAsk[subject].push(msgId);
        this.sendBy(now + QUESTION_DELAY_MS[subject]);
    }

    dropAnswer(msgId: MsgId, now: number) {
        this.unwanted.push(msgId);
        this.sendBy(now + CANCELLATION_DELAY_MS);
    }

    write(packet: PacketBuilder, room: number, now: number) {
        this.writeQuestion(packet, "state");
        this.writeQuestion(packet, "answer");
        const dropped = this.unwanted.splice(Math.max(0, this.unwanted.length - room));
        for (const msgId of dropped) packet.add([new Api.RpcDropAnswer({ reqMsgId: bigInt(msgId) }).getBytes()]);
        const isDone = !this.toAsk.state.length && !this.toAsk.answer.length && !this.unwanted.length;
        this.dueAt = isDone ? Infinity : now;
    }

    takeAsked(questionId: MsgId): MsgId[] | undefined {
        const question = this.asked.find(({ subject, msgId }) => subject === "state" && msgId === questionId);
        this.asked = this.asked.filter((other) => other !== question);
        return question?.about;
    }

    refused(msgId: MsgId, now: number) {
        const isRefused = (question: Question) => question.msgId === msgId || question.envelope.containerId === msgId;
        const refused = this.asked.filter(isRefused);
        this.asked = this.asked.filter((question) => !isRefused(question));
        for (const { subject, about } of refused) for (const id of about) this.ask(subject, id, now);
    }

    private writeQuestion(packet: PacketBuilder, subject: Subject) {
        const about = this.toAsk[subject].splice(-MAX_IDS_IN_MESSAGE);
        if (!about.length) return;
        const msgIds = about.map((msgId) => bigInt(msgId));
        const question = subject === "state" ? new Api.MsgsStateReq({ msgIds }) : new Api.MsgResendReq({ msgIds });
        const asked = { subject, about, msgId: packet.add([question.getBytes()]), envelope: packet.envelope };
        this.asked = [...this.asked, asked].slice(-REMEMBERED);
    }

    private sendBy(at: number) {
        this.dueAt = Math.min(this.dueAt, at);
    }
}
