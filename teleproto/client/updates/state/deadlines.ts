const LONGEST_WAITING_COUNT = 20;

export function earliest(...times: (number | undefined)[]): number {
    let first = Infinity;
    for (const time of times) if (time !== undefined && time < first) first = time;
    return first;
}

export function gapDeadlineOf(waiting: readonly { receivedAt: number }[], waitMs: number): number | undefined {
    if (!waiting.length) return undefined;
    return earliest(...waiting.slice(0, LONGEST_WAITING_COUNT).map(({ receivedAt }) => receivedAt)) + waitMs;
}
