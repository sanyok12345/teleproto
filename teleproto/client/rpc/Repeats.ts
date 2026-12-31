const LONGEST_BACKOFF_S = 60;
const LONGEST_WAIT_S = 14 * 24 * 60 * 60;
const ASKED_WAIT = /^(?:(?:FLOOD|FLOOD_PREMIUM|FLOOD_TEST_PHONE|2FA_CONFIRM)_WAIT|TAKEOUT_INIT_DELAY)_(\d+)$/;
const SHORT_WAIT = /^(?:WORKER_BUSY_TOO_LONG_RETRY$|FLOOD_SKIP_FAILED_WAIT)/;

export interface Refusal {
    readonly errorMessage?: string;
    readonly isTemporary?: boolean;
}

export function askedSeconds({ errorMessage = "" }: Refusal): number | undefined {
    const asked = ASKED_WAIT.exec(errorMessage);
    return asked ? Number(asked[1]) : undefined;
}

export function fixedPause(refusal: Refusal): number | undefined {
    if (SHORT_WAIT.test(refusal.errorMessage ?? "")) return 1;
    const asked = askedSeconds(refusal);
    return asked === undefined ? undefined : Math.min(Math.max(asked, 1), LONGEST_WAIT_S);
}

export class Repeats {
    private sends = 1;
    private pausedS = 0;
    private backoffS = 1;

    constructor(
        private readonly minSends: number,
        private readonly maxPausesS: number
    ) {}

    another(): boolean {
        if (this.sends >= this.minSends) return false;
        this.sends++;
        return true;
    }

    pauseAfter(refusal: Refusal, isPassing = refusal.isTemporary): number | undefined {
        if (!isPassing) return undefined;
        const fixed = fixedPause(refusal);
        const seconds = fixed ?? this.backoffS;
        if (this.pausedS + seconds <= this.maxPausesS) this.sends++;
        else if (!this.another()) return undefined;
        this.pausedS += seconds;
        if (fixed !== undefined) this.backoffS = 1;
        else if (this.backoffS < LONGEST_BACKOFF_S) this.backoffS *= 2;
        return seconds;
    }
}
