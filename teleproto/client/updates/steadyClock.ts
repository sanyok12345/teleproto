let latest = 0;
let setBackBy = 0;

export function steadyNow(): number {
    const now = Date.now();
    if (now < latest) setBackBy += latest - now;
    latest = now;
    return now + setBackBy;
}

export function toClockTime(steadyTime?: number): number | undefined {
    return steadyTime === undefined ? undefined : steadyTime - setBackBy;
}
