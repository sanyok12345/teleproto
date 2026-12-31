import type { RequestState } from "./RequestState";

export class RequestQueue {
    private readonly again = new Set<RequestState>();
    private readonly fresh = new Set<RequestState>();
    private readonly held = new Set<RequestState>();

    get size(): number {
        return this.again.size + this.fresh.size + this.held.size;
    }

    get hasNext(): boolean {
        return this.again.size > 0 || this.fresh.size > 0;
    }

    get first(): RequestState | undefined {
        return (this.again.size ? this.again : this.fresh).values().next().value;
    }

    has(state: RequestState): boolean {
        return this.again.has(state) || this.fresh.has(state) || this.held.has(state);
    }

    add(state: RequestState) {
        this.fresh.add(state);
    }

    addAgain(state: RequestState) {
        this.again.add(state);
    }

    *next(): Iterable<RequestState> {
        yield* this.again;
        yield* this.fresh;
    }

    remove(state: RequestState): boolean {
        return this.fresh.delete(state) || this.again.delete(state) || this.held.delete(state);
    }

    hold(state: RequestState) {
        this.remove(state);
        this.held.add(state);
    }

    release() {
        for (const state of this.held) this.again.add(state);
        this.held.clear();
    }

    takeAll(): RequestState[] {
        const all = [...this.again, ...this.held, ...this.fresh];
        for (const queue of [this.again, this.held, this.fresh]) queue.clear();
        return all;
    }
}
