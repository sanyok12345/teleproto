import Deferred from "../../../extensions/Deferred";
import type { AnyUpdate } from "./updateNames";

export class ReadyGate {
    private readonly waiting = new Set<Deferred>();

    constructor(
        private readonly isReady: () => boolean,
        private readonly prepare: (update: AnyUpdate) => Promise<unknown>
    ) {}

    pass(update: AnyUpdate): Promise<void> | undefined {
        const { waiting } = this;
        const isReady = this.isReady();
        if (isReady && !waiting.size) return undefined;
        const turn = new Deferred();
        const leave = () => void waiting.delete(turn);
        waiting.add(turn);
        turn.promise.then(leave, leave);
        if (isReady) this.open();
        else this.prepare(update).then(() => (this.isReady() ? this.open() : turn.resolve()), turn.reject);
        return turn.promise;
    }

    private open(): void {
        for (const { resolve } of this.waiting) resolve();
    }
}
