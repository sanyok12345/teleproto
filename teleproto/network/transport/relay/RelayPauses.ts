const MIN_PAUSE_MS = 2_000;
const MAX_PAUSE_MS = 30_000;

export class RelayPauses {
    private pauseMs = 0;
    private endsAt = -Infinity;

    get leftMs(): number {
        return Math.max(0, this.endsAt - performance.now());
    }

    extend() {
        this.pauseMs = Math.min(Math.max(this.pauseMs * 2, MIN_PAUSE_MS), MAX_PAUSE_MS);
        this.endsAt = performance.now() + this.pauseMs;
    }

    reset() {
        this.pauseMs = 0;
        this.endsAt = -Infinity;
    }
}
