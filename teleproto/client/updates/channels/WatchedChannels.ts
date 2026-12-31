export class WatchedChannels {
    private readonly watchers = new Map<string, number>();
    private readonly backfills = new Map<string, number>();

    get ids(): string[] {
        return [...this.watchers.keys()];
    }

    has(channelId: string): boolean {
        return this.watchers.has(channelId);
    }

    backfillOf(channelId: string): number {
        return this.backfills.get(channelId) ?? 0;
    }

    add(channelId: string, backfill: number): void {
        this.watchers.set(channelId, (this.watchers.get(channelId) ?? 0) + 1);
        if (backfill > 0) this.backfills.set(channelId, Math.max(this.backfillOf(channelId), backfill));
    }

    leave(channelId: string): void {
        const watchers = this.watchers.get(channelId) ?? 0;
        if (watchers > 1) {
            this.watchers.set(channelId, watchers - 1);
        } else {
            this.watchers.delete(channelId);
            this.backfills.delete(channelId);
        }
    }

    drop(channelId: string): void {
        this.watchers.delete(channelId);
    }

    clear(): void {
        this.watchers.clear();
        this.backfills.clear();
    }
}
