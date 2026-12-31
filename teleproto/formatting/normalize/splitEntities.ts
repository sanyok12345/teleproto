import type { TextEntity } from "../model";
import { SPLITTABLE_TYPES, entityEnd, isPre, isSplittable, sortEntities, splittableIndex } from "../rules";

const INT32_MAX = 2147483647;

class EntitySplitter {
    readonly pieces: TextEntity[] = [];
    private readonly runs = SPLITTABLE_TYPES.map((type) => ({ type, begin: 0, end: 0 }));
    private taken = 0;

    constructor(private readonly entities: readonly TextEntity[]) {}

    splitAt(offset: number): void {
        while (this.taken < this.entities.length && this.entities[this.taken].offset < offset) {
            this.join(this.entities[this.taken++]);
        }
        this.cut(offset);
    }

    private join(entity: TextEntity): void {
        if (!isSplittable(entity)) throw new Error(`Unexpected ${entity.type} among splittable entities`);
        const run = this.runs[splittableIndex(entity.type)];
        if (run.end !== 0 && entity.offset <= run.end) {
            run.end = Math.max(run.end, entityEnd(entity));
            return;
        }
        this.cut(entity.offset);
        run.begin = entity.offset;
        run.end = entityEnd(entity);
    }

    private cut(offset: number): void {
        for (const run of this.runs) {
            if (run.end === 0 || run.begin >= offset) continue;
            const end = Math.min(run.end, offset);
            this.pieces.push({ type: run.type, offset: run.begin, length: end - run.begin });
            if (end === run.end) run.end = 0;
            run.begin = end;
        }
    }
}

export function splitEntities(entities: readonly TextEntity[], others: readonly TextEntity[]): TextEntity[] {
    const splitter = new EntitySplitter(entities);
    const open: TextEntity[] = [];
    const goTo = (offset: number) => {
        while (open.length && entityEnd(open[open.length - 1]) <= offset) {
            const closed = open.pop()!;
            const { length } = splitter.pieces;
            splitter.splitAt(entityEnd(closed));
            if (isPre(closed)) splitter.pieces.length = length;
        }
        splitter.splitAt(offset);
    };
    for (const other of others) {
        goTo(other.offset);
        open.push(other);
    }
    goTo(INT32_MAX);
    return sortEntities(splitter.pieces);
}
