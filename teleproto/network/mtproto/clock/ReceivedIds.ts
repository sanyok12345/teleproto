const KNOWN_AT_LEAST = 1000;
const FIRST_SIZE = 32;
const NONE = new BigUint64Array(0);

export type Registration = "new" | "repeated" | "forgotten";

export class ReceivedIds {
    private ids = NONE;
    private count = 0;

    register(id: bigint): Registration {
        if (this.count === 2 * KNOWN_AT_LEAST) this.forgetHalf();
        if (this.count === this.ids.length) this.grow();
        if (!this.count || id > this.ids[this.count - 1]) {
            this.ids[this.count++] = id;
            return "new";
        }
        return this.insert(id);
    }

    has(id: bigint): boolean {
        const index = this.lowerBound(id);
        return index < this.count && this.ids[index] === id;
    }

    clear() {
        this.ids = NONE;
        this.count = 0;
    }

    private insert(id: bigint): Registration {
        if (id < this.ids[0] && this.count >= KNOWN_AT_LEAST) return "forgotten";
        const index = this.lowerBound(id);
        if (this.ids[index] === id) return "repeated";
        this.ids.copyWithin(index + 1, index, this.count++);
        this.ids[index] = id;
        return "new";
    }

    private lowerBound(id: bigint): number {
        let low = 0;
        let high = this.count;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (this.ids[middle] < id) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    private forgetHalf() {
        this.ids.copyWithin(0, KNOWN_AT_LEAST);
        this.count = KNOWN_AT_LEAST;
    }

    private grow() {
        const larger = new BigUint64Array(Math.min(this.ids.length * 2 || FIRST_SIZE, 2 * KNOWN_AT_LEAST));
        larger.set(this.ids);
        this.ids = larger;
    }
}
