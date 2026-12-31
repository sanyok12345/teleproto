import type { Connection } from "../../connection/Connection";

export interface Health {
    worked(): void;
    failed(hasAnswered?: boolean): void;
    checking(): void;
    checked(): void;
}

export interface Candidate {
    readonly connection: Connection;
    readonly health: Health;
    readonly needsCheck: boolean;
    readonly isDirect: boolean;
}

export interface OpenConnection extends Candidate {
    readonly roundTripMs?: number;
}

export interface Route {
    readonly isProxied: boolean;
    next(isLast: boolean): Candidate;
}

const UNKNOWN: Health = { worked() {}, failed() {}, checking() {}, checked() {} };

export function fixedRoute(first: Connection, nextConnection?: () => Connection): Route {
    let latest: Connection | undefined;
    const next = () => {
        latest = latest ? nextConnection?.() ?? latest.clone() : first;
        return { connection: latest, health: UNKNOWN, needsCheck: false, isDirect: false };
    };
    return { isProxied: false, next };
}
