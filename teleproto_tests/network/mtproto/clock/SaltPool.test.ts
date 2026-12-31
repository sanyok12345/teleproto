import { expect, test } from "vitest";
import { bareSalt, SaltPool, type FutureSalt, type SaltHome } from "../../../../teleproto/network/mtproto/clock/SaltPool";

const salt = (value: number, validSince: number, validUntil: number): FutureSalt => ({ salt: BigInt(value), validSince, validUntil });

function pool(...salts: FutureSalt[]) {
    const home: SaltHome = { salts };
    return { home, salts: new SaltPool(home) };
}

test("the salt that began last is used, until a minute before its end", () => {
    const { salts } = pool(salt(3, 3600, 7200), salt(1, 0, 3600), salt(2, 1800, 5400));
    expect([1000, 1799, 1800, 3599, 3600, 9000].map((time) => salts.current(time))).toEqual([1n, 1n, 2n, 2n, 3n, 3n]);
    expect([7139, 7140].map((time) => salts.isValid(time))).toEqual([true, false]);
});

test("more salts are needed when none is left for later or the present one ends", () => {
    const { salts } = pool(salt(1, 0, 3600), salt(2, 1800, 5400));
    expect([1000, 1800].map((time) => salts.needsMore(time))).toEqual([false, true]);
    const late = pool(salt(1, 0, 3600), salt(2, 9000, 12_600));
    expect([1000, 3540].map((time) => late.salts.needsMore(time))).toEqual([false, true]);
});

test("without salts a random one is used, and it is never valid", () => {
    const [first, second] = [pool().salts, pool().salts];
    expect([first.isValid(1), first.needsMore(1), first.current(1) === second.current(1)]).toEqual([false, true, false]);
    expect(first.current(1)).toBe(first.current(9000));
    first.refill([]);
    expect(first.isValid(1)).toBe(false);
});

test("a salt from a refusal takes the place of all others for ten minutes", () => {
    const { salts, home } = pool(salt(1, 0, 3600), salt(2, 1800, 5400));
    salts.replace(7n, 1000);
    expect([salts.current(1900), salts.needsMore(1000)]).toEqual([7n, true]);
    expect([1539, 1540].map((time) => salts.isValid(time))).toEqual([true, false]);
    expect(home.salts).toEqual([bareSalt(7n, 1000)]);
});

test("a session leaves its salts to the next one", () => {
    const { salts, home } = pool(salt(1, 0, 3600));
    expect(salts.current(1000)).toBe(1n);
    salts.refill([salt(3, 3600, 7200), salt(2, 1800, 5400)]);
    expect(home.salts.map((known) => known.salt)).toEqual([1n, 2n, 3n]);
    expect([1000, 1800, 3600].map((time) => new SaltPool(home).current(time))).toEqual([1n, 2n, 3n]);
    salts.refill([]);
    expect([home.salts.length, salts.needsMore(1000)]).toEqual([3, false]);
});
