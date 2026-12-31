import { AttemptLimits } from "../../network/session/connecting/AttemptLimits";

function monotonic(date: number): number {
    return date - Date.now() + performance.now();
}

/** The pauses between attempts to connect, with the methods of version 1.237. */
export class ConnectThrottle {
    constructor(readonly limits = new AttemptLimits()) {}

    setOnline(isOnline: boolean) {
        this.limits.setNeeded(isOnline);
    }

    nextAttemptAt(): number {
        const pauseMs = this.limits.pause();
        return pauseMs > 0 ? Date.now() + pauseMs : 0;
    }

    attempt(now = Date.now()) {
        this.limits.attempt(monotonic(now));
    }

    transportFlooded(now = Date.now()) {
        this.limits.flooded(monotonic(now));
    }

    connected() {
        this.limits.connected();
    }

    networkChanged() {
        this.limits.clear();
    }
}
