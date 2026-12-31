export interface Quota {
    readonly ms: number;
    readonly bytes: number;
}

export interface SentPart {
    readonly bytes: number;
    readonly at: number;
}

class Window {
    private readonly parts: SentPart[] = [];
    private total = 0;

    constructor(
        private readonly ms: number,
        private readonly mostBytes: number
    ) {}

    freeAt(bytes: number, now: number): number {
        while (this.parts.length && this.parts[0].at + this.ms <= now) this.total -= this.parts.shift()!.bytes;
        let at = this.parts.at(-1)?.at ?? now;
        let tooMuch = this.total + bytes - this.mostBytes;
        for (let i = 0; tooMuch > 0 && i < this.parts.length; i++) {
            tooMuch -= this.parts[i].bytes;
            at = Math.max(at, this.parts[i].at + this.ms);
        }
        return at;
    }

    add(part: SentPart) {
        let index = this.parts.length;
        while (index > 0 && this.parts[index - 1].at > part.at) index--;
        this.parts.splice(index, 0, part);
        this.total += part.bytes;
    }

    remove(part: SentPart) {
        const index = this.parts.lastIndexOf(part);
        if (index < 0) return;
        this.parts.splice(index, 1);
        this.total -= part.bytes;
    }
}

export class SpeedLimit {
    private windows: Window[] = [];
    private bookedAt = Infinity;

    constructor(
        private readonly quotas: readonly Quota[],
        private readonly marginMs: number
    ) {}

    book(bytes: number): SentPart {
        const now = performance.now();
        if (now < this.bookedAt) this.windows = this.quotas.map((quota) => new Window(quota.ms + this.marginMs, quota.bytes));
        this.bookedAt = now;
        const part = { bytes, at: Math.max(now, ...this.windows.map((window) => window.freeAt(bytes, now))) };
        for (const window of this.windows) window.add(part);
        return part;
    }

    correct(part: SentPart, bytes: number, at = part.at) {
        if (bytes === part.bytes && at === part.at) return;
        for (const window of this.windows) window.remove(part);
        Object.assign(part, { bytes, at });
        for (const window of this.windows) window.add(part);
    }
}
