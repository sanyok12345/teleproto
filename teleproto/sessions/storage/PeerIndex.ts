import type { JsonStore } from "./JsonStore";
import { NAME, PHONE, USERNAME } from "./peerRow";

const FIELDS = [USERNAME, PHONE, NAME];
const LONG_SEARCH_MS = 50;
const PAUSE_FACTOR = 20;

export class PeerIndex {
    private readonly owners = new Map<string, string>();
    private readonly versions = new Map<string, string | undefined>();
    private pausedUntil = 0;

    constructor(
        private readonly store: JsonStore,
        private readonly prefix: string
    ) {}

    find(field: number, value: string): any[] | undefined {
        const row = this.ownerOf(field, value);
        if (row) return row;
        const hasLostOwner = this.owners.delete(`${field}:${value}`);
        if (hasLostOwner) this.versions.clear();
        else if (performance.now() < this.pausedUntil) return undefined;
        this.refresh();
        return this.ownerOf(field, value);
    }

    add(row: any[]): void {
        const id = String(row[0]);
        for (const field of FIELDS) {
            const key = `${field}:${row[field]}`;
            if (row[field] && this.owners.get(key) !== id && !this.ownerOf(field, row[field])) this.owners.set(key, id);
        }
    }

    private refresh(): void {
        const startedAt = performance.now();
        for (const key of this.store.keys(this.prefix)) {
            const id = key.slice(this.prefix.length);
            const version = this.store.version?.(key);
            if (version && this.versions.get(id) === version) continue;
            const row = this.read(id);
            if (row) this.add(row);
            this.versions.set(id, version);
        }
        const now = performance.now();
        const tookMs = now - startedAt;
        this.pausedUntil = tookMs > LONG_SEARCH_MS ? now + PAUSE_FACTOR * tookMs : 0;
    }

    private ownerOf(field: number, value: string): any[] | undefined {
        const id = this.owners.get(`${field}:${value}`);
        const row = id === undefined ? undefined : this.read(id);
        return row?.[field] === value ? row : undefined;
    }

    private read(id: string): any[] | undefined {
        const row = this.store.get(this.prefix + id);
        return Array.isArray(row) && row.length >= 5 && String(row[0]) === id ? row : undefined;
    }
}
