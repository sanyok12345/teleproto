const RECENTLY_MS = 10_000;
const CHOICE = { good: 0, failed: 1, checking: 2 } as const;

type State = keyof typeof CHOICE;

export class AddressHealth {
    private verdict: Exclude<State, "checking"> = "good";
    private isChecking = false;
    private failedAt = -Infinity;
    private hasWorked = false;
    private wasReached = false;

    worked() {
        this.verdict = "good";
        this.isChecking = false;
        this.hasWorked = true;
    }

    failed(hasAnswered = false) {
        this.verdict = "failed";
        this.isChecking = false;
        this.failedAt = performance.now();
        this.wasReached = hasAnswered || this.hasWorked;
        this.hasWorked = false;
    }

    checking() {
        this.isChecking = true;
    }

    checked() {
        this.isChecking = false;
    }

    get isGood() {
        return this.state === "good";
    }

    get hasFailed() {
        return this.state === "failed";
    }

    get failedRecently() {
        return performance.now() - this.failedAt < RECENTLY_MS;
    }

    get mayComeFirst() {
        return this.wasReached || !this.failedRecently;
    }

    isBetterThan(other: AddressHealth): boolean {
        if (this.state !== other.state) return CHOICE[this.state] < CHOICE[other.state];
        return this.state === "failed" && this.failedAt < other.failedAt;
    }

    private get state(): State {
        return this.isChecking ? "checking" : this.verdict;
    }
}
