interface Slot<T> {
    readonly key: string;
    value: T;
    older?: Slot<T>;
    newer?: Slot<T>;
}

export class RecencyMap<T> {
    private readonly slots = new Map<string, Slot<T>>();
    private oldest?: Slot<T>;
    private newest?: Slot<T>;

    get size(): number {
        return this.slots.size;
    }

    get(key: string): T | undefined {
        return this.slots.get(key)?.value;
    }

    renew(key: string): void {
        const slot = this.slots.get(key);
        if (!slot || slot === this.newest) return;
        this.unlink(slot);
        this.append(slot);
    }

    set(key: string, value: T): void {
        const known = this.slots.get(key);
        if (known) {
            known.value = value;
            this.renew(key);
            return;
        }
        const slot: Slot<T> = { key, value, older: undefined, newer: undefined };
        this.slots.set(key, slot);
        this.append(slot);
    }

    delete(key: string): boolean {
        const slot = this.slots.get(key);
        if (!slot) return false;
        this.unlink(slot);
        return this.slots.delete(key);
    }

    deleteOldest(): void {
        if (this.oldest) this.delete(this.oldest.key);
    }

    clear(): void {
        this.slots.clear();
        this.oldest = this.newest = undefined;
    }

    *[Symbol.iterator](): Generator<[key: string, value: T]> {
        for (let slot = this.oldest; slot; slot = slot.newer) yield [slot.key, slot.value];
    }

    private append(slot: Slot<T>): void {
        slot.older = this.newest;
        slot.newer = undefined;
        if (this.newest) this.newest.newer = slot;
        else this.oldest = slot;
        this.newest = slot;
    }

    private unlink({ older, newer }: Slot<T>): void {
        if (older) older.newer = newer;
        else this.oldest = newer;
        if (newer) newer.older = older;
        else this.newest = older;
    }
}
