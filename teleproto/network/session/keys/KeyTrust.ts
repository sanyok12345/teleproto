import type { AuthKey } from "../../../crypto/AuthKey";
import type { ServerClock } from "../../mtproto/clock/ServerClock";

const YOUNG_S = 60;
const DAY_S = 86_400;

export type Verdict = "kept" | "suspended" | "gone";

export class KeyTrust {
    private workedAt = -Infinity;

    constructor(
        private readonly key: AuthKey,
        private readonly clock: ServerClock,
        private readonly isLogin: boolean
    ) {}

    worked(now: number) {
        this.workedAt = now;
    }

    giveUp() {
        this.workedAt = -Infinity;
    }

    judge(now: number): Verdict {
        const ageS = this.clock.at(now) - this.key.createdAt;
        if (!this.clock.isReliable || ageS < YOUNG_S) return "kept";
        const hasWorkedToday = this.workedAt > now - DAY_S * 1000;
        return this.isLogin && ageS > DAY_S && hasWorkedToday ? "suspended" : "gone";
    }
}
