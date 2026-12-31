const LOOK_EVERY_MS = 10_000;
const SLEEP_MS = 5_000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let lead = 0;

function measureLead(): number {
    return Date.now() - performance.now();
}

function look() {
    const latest = measureLead();
    const hasSlept = latest - lead > SLEEP_MS;
    lead = latest;
    if (hasSlept) for (const listener of [...listeners]) listener();
}

export function onWakeUp(listener: () => void): () => void {
    if (!timer) {
        lead = measureLead();
        timer = setInterval(look, LOOK_EVERY_MS);
        (timer as { unref?: () => void }).unref?.();
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearInterval(timer);
        timer = undefined;
    };
}
