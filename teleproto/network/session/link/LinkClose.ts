import { InvalidBufferError, SecurityError } from "../../../errors";

export type LinkCloseReason = "lost" | "bad-key" | "flood" | "restart" | "fault";

export interface LinkClose {
    readonly reason: LinkCloseReason;
    readonly error?: unknown;
}

export function reasonOf(error: unknown): LinkCloseReason {
    if (error instanceof InvalidBufferError && error.code === 404) return "bad-key";
    if (error instanceof InvalidBufferError && error.code === 429) return "flood";
    return error instanceof SecurityError ? "fault" : "lost";
}

export function whyClosed({ reason, error }: LinkClose): string {
    return error === undefined ? reason : `${reason}: ${error}`;
}
