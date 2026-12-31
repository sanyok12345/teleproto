import { RecencyMap } from "../extensions/RecencyMap";
import type { CachedPeer } from "./cachedPeers";

interface Entry {
    peer: CachedPeer;
    writtenAt: number;
}

export class PeerSegment {
    private readonly entries = new RecencyMap<Entry>();

    constructor(
        private readonly max: number,
        private readonly ttl: number,
        private readonly pinnedKeys: ReadonlySet<string>
    ) {}

    get size(): number {
        return this.entries.size;
    }

    read(key: string): CachedPeer | undefined {
        const entry = this.entries.get(key);
        if (!entry) return undefined;
        if (this.ttl > 0 && !this.pinnedKeys.has(key) && this.isExpired(entry, Date.now())) {
            this.entries.delete(key);
            return undefined;
        }
        this.entries.renew(key);
        return entry.peer;
    }

    write(key: string, peer: CachedPeer): void {
        this.entries.set(key, { peer, writtenAt: this.ttl > 0 ? Date.now() : 0 });
        if (this.ttl > 0) this.dropExpired(Date.now());
        if (this.max > 0 && this.size > this.max) this.dropOldest();
    }

    delete(key: string): boolean {
        return this.entries.delete(key);
    }

    clear(): void {
        this.entries.clear();
    }

    private isExpired({ writtenAt }: Entry, now: number): boolean {
        return now - writtenAt > this.ttl;
    }

    private dropExpired(now: number): void {
        for (const [key, entry] of this.entries) {
            if (this.pinnedKeys.has(key)) continue;
            if (!this.isExpired(entry, now)) break;
            this.entries.delete(key);
        }
    }

    private dropOldest(): void {
        for (const [key] of this.entries) {
            if (this.pinnedKeys.has(key)) continue;
            this.entries.delete(key);
            if (this.size <= this.max) break;
        }
    }
}
