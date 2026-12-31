import { Alarm } from "../../../extensions/Alarm";
import type { RequestState } from "./RequestState";

const LONGEST_PAUSE_S = 64;

export class PostponedRequests {
    private readonly returnAt = new Map<RequestState, number>();
    private readonly alarm = new Alarm(() => this.giveBackDue(performance.now()));

    constructor(private readonly giveBack: (states: RequestState[]) => void) {}

    get size(): number {
        return this.returnAt.size;
    }

    has(state: RequestState): boolean {
        return this.returnAt.has(state);
    }

    add(state: RequestState, longestS = Infinity): boolean {
        const pauseS = Math.min(state.pausedS + 1, LONGEST_PAUSE_S);
        if (state.pausedS + pauseS > longestS) return false;
        state.pausedS += pauseS;
        const at = performance.now() + pauseS * 1000;
        this.returnAt.set(state, at);
        this.alarm.ringBy(at);
        return true;
    }

    remove(state: RequestState): boolean {
        return this.returnAt.delete(state);
    }

    takeAll(): RequestState[] {
        const all = [...this.returnAt.keys()];
        this.returnAt.clear();
        this.alarm.stop();
        return all;
    }

    private giveBackDue(now: number) {
        const due: RequestState[] = [];
        for (const [state, at] of this.returnAt) {
            if (at > now) this.alarm.ringBy(at);
            else due.push(state);
        }
        for (const state of due) this.returnAt.delete(state);
        if (due.length) this.giveBack(due);
    }
}
