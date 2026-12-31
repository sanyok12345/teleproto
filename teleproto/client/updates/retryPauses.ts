export const ANSWER_DEADLINE_MS = 120_000;
export const MAX_GAP_PAUSE_MS = 5000;

export function nextRetryDelaySeconds(previous: number): number {
    if (!previous) return 1;
    if (previous >= 32) return 60 + Math.random() * 20;
    return previous * 2;
}
