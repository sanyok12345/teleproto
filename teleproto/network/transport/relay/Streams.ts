import type { RelaySocket } from "./RelaySocket";

const MAX_ID = 0xffffff;
const MAX_CLOSED = 4096;

export class Streams {
    private readonly open = new Map<number, RelaySocket>();
    private readonly closed = new Set<number>();
    private lastId = 0;

    get size(): number {
        return this.open.size;
    }

    get(id: number): RelaySocket | undefined {
        return this.open.get(id);
    }

    all(): RelaySocket[] {
        return [...this.open.values()];
    }

    wasClosed(id: number): boolean {
        return this.closed.has(id);
    }

    add(stream: RelaySocket) {
        do this.lastId = (this.lastId % MAX_ID) + 1;
        while (this.open.has(this.lastId) || this.closed.has(this.lastId));
        stream.id = this.lastId;
        this.open.set(stream.id, stream);
    }

    remove({ id }: RelaySocket): boolean {
        if (!this.open.delete(id)) return false;
        this.closed.add(id);
        if (this.closed.size > MAX_CLOSED) this.closed.delete(this.closed.values().next().value!);
        return true;
    }
}
