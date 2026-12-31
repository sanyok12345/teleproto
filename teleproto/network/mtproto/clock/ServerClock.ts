import { secondOf, type MsgId } from "./MessageIds";

const TOLERANCE_S = 1e-4;
const LONGEST_LAG_S = 15;

export class ServerClock {
    private offsetS = (Date.now() - performance.now()) / 1000;
    private isMeasured = false;

    get isReliable(): boolean {
        return this.isMeasured;
    }

    at(now: number): number {
        return now / 1000 + this.offsetS;
    }

    observe(time: number, now: number) {
        if (this.isMeasured && time <= this.at(now) + TOLERANCE_S) return;
        this.offsetS = time - now / 1000;
        this.isMeasured = true;
    }

    correct(time: number, now: number) {
        this.offsetS = time - now / 1000;
        this.isMeasured = false;
    }

    compare(answerId: MsgId, questionId: MsgId, now: number) {
        if (secondOf(answerId) < secondOf(questionId) - LONGEST_LAG_S) this.correct(secondOf(answerId), now);
    }
}
