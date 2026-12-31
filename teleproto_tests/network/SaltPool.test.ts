import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { SaltPool, type SavedSalts } from "../../teleproto/network/mtproto/SaltPool";

const NOW = 1_800_000_000;
const HALF_HOUR = 1800;

const answer = (count: number) =>
    new Api.FutureSalts({
        reqMsgId: bigInt(1),
        now: NOW,
        salts: Array.from({ length: count }, (_, i) => new Api.FutureSalt({ validSince: NOW + i * HALF_HOUR, validUntil: NOW + (i + 2) * HALF_HOUR, salt: bigInt(i + 1) })),
    });

async function keyOf(seed: number) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, seed));
    return key;
}

async function filled(count: number, onNews?: () => void) {
    const key = await keyOf(7);
    const pool = new SaltPool(key, onNews);
    pool.endRefill(answer(count));
    return { key, pool };
}

const at = (pool: SaltPool, seconds: number) => pool.current(NOW + seconds)?.toString();

test("the salt that began last is used, also after the time was corrected", async () => {
    const { pool } = await filled(3);
    expect([0, HALF_HOUR - 1, HALF_HOUR, 2 * HALF_HOUR].map((seconds) => at(pool, seconds))).toEqual(["1", "1", "2", "3"]);
    expect([4 * HALF_HOUR - 61, 4 * HALF_HOUR - 60, -1].map((seconds) => at(pool, seconds))).toEqual(["3", undefined, undefined]);
    expect(at(pool, 0)).toBe("1");
});

test("more salts are asked for when none is left for later, once a minute at most", async () => {
    const { pool } = await filled(2);
    expect([pool.needsRefill(NOW), pool.needsRefill(NOW + HALF_HOUR)]).toEqual([false, true]);
    const asks = (now: number) => pool.needsRefill(NOW + HALF_HOUR, now);
    pool.beginRefill(1_000_000);
    expect(asks(1_060_000)).toBe(false);
    pool.endRefill();
    expect([asks(1_059_999), asks(1_060_000)]).toEqual([false, true]);
});

test("new salts are news and are saved with the ID of their key until the last one is over", async () => {
    const onNews = vi.fn();
    const { key, pool } = await filled(2, onNews);
    expect(onNews).toHaveBeenCalledTimes(1);
    const saved: SavedSalts = { keyId: String(key.keyId), salts: [[NOW + HALF_HOUR, NOW + 3 * HALF_HOUR, "2"], [NOW, NOW + 2 * HALF_HOUR, "1"]] };
    expect([pool.snapshot(NOW), pool.snapshot(NOW + 3 * HALF_HOUR - 61)]).toEqual([saved, saved]);
    expect([pool.snapshot(NOW + 3 * HALF_HOUR - 60), new SaltPool(key).snapshot(NOW)]).toEqual([undefined, undefined]);
});

test("salts serve only the key they were given for", async () => {
    const { key, pool } = await filled(2);
    const saved = pool.snapshot(NOW)!;
    const [own, foreign] = [new SaltPool(key), new SaltPool(await keyOf(8))];
    for (const other of [own, foreign]) other.restore(saved);
    expect([at(own, 0), at(foreign, 0), foreign.snapshot(NOW)]).toEqual(["1", undefined, undefined]);
    await key.setKey(Buffer.alloc(256, 9));
    expect([at(pool, 0), pool.count]).toEqual([undefined, 0]);
});
