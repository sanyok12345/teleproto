export type ConnectionBreakReason = "disconnected" | "rekey" | "auth-broken";

export class SessionStopped extends Error {
    constructor(
        readonly cause: Error,
        readonly reason: ConnectionBreakReason = "disconnected",
        readonly isBroken = false
    ) {
        super(cause.message);
    }
}

export class SessionReplacedError extends Error {}
