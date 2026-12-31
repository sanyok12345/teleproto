import { Buffer, crypto } from "../../../platform";
import type { ServerClock } from "./ServerClock";

export type MsgId = bigint;

const RANDOM_BITS = 22;
const RANDOM_MASK = 2 ** RANDOM_BITS - 1;
const pool = Buffer.alloc(1024);
let used = pool.length;

function random32(): number {
    if (used === pool.length) {
        crypto.randomFill(pool, 0, pool.length);
        used = 0;
    }
    used += 4;
    return pool.readUInt32LE(used - 4);
}

export function secondOf(msgId: MsgId): number {
    return Number(msgId >> 32n);
}

export function timeOf(msgId: MsgId): number {
    return Number(msgId) / 2 ** 32;
}

export class MessageIds {
    private last = 0n;
    private contentCount = 0;

    constructor(private readonly clock: ServerClock) {}

    next(now: number): MsgId {
        const random = random32();
        const id = (BigInt(Math.floor(this.clock.at(now) * 2 ** 32)) ^ BigInt(random & RANDOM_MASK)) & ~3n;
        this.last = id > this.last ? id : this.last + 8n * BigInt((random >>> RANDOM_BITS) + 1);
        return this.last;
    }

    sequence(isContent: boolean): number {
        return isContent ? this.contentCount++ * 2 + 1 : this.contentCount * 2;
    }

    followClock() {
        this.last = 0n;
    }

    reset() {
        this.followClock();
        this.contentCount = 0;
    }
}
