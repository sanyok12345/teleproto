import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { DcStateRegistry } from "../../teleproto/network/dc/DcState";

const NOW = 1_800_000_000;
const always = () => true;

beforeEach(() => void vi.useFakeTimers({ now: NOW * 1000 }));
afterEach(() => void vi.useRealTimers());

async function keyOf(seed: number) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, seed));
    return key;
}

const salts = (salt: number) => new Api.FutureSalts({ reqMsgId: bigInt(1), now: NOW, salts: [new Api.FutureSalt({ validSince: NOW, validUntil: NOW + 3600, salt: bigInt(salt) })] });

test("what one run has learned the next one remembers, for every data center", async () => {
    const keys = [await keyOf(1), await keyOf(2), await keyOf(3)];
    let saved: unknown;
    const run = () => {
        const registry: DcStateRegistry = new DcStateRegistry({ read: () => saved, changed: () => (saved = JSON.parse(JSON.stringify(registry.snapshot(always) ?? null))) });
        return registry;
    };
    const first = run();
    first.clock.observe(NOW - 3600);
    [2, 4].forEach((dcId, i) => first.get(dcId, keys[i]).salts.endRefill(salts(dcId * 11)));
    const second = run();
    expect(String(second.get(2, keys[0]).salts.current(NOW))).toBe("22");
    expect(second.clock.offset).toBe(-3600);
    second.clock.observe(NOW - 3600);
    second.get(5, keys[2]).salts.endRefill(salts(55));
    const third = run();
    expect([2, 4, 5].map((dcId, i) => String(third.get(dcId, keys[i]).salts.current(NOW)))).toEqual(["22", "44", "55"]);
});

test("only salts of saved keys are worth saving", async () => {
    const registry = new DcStateRegistry();
    registry.clock.observe(NOW);
    expect(registry.snapshot(always)).toBeUndefined();
    registry.get(203, await keyOf(1)).salts.endRefill(salts(1));
    expect(registry.snapshot((dcId) => dcId < 200)).toBeUndefined();
    registry.get(2, await keyOf(2)).salts.endRefill(salts(2));
    expect(Object.keys(registry.snapshot((dcId) => dcId < 200)!.dcs)).toEqual(["2"]);
});

test.each([
    ["nothing", undefined],
    ["a text", "abc"],
    ["other parts", { clock: [NOW, NOW], dcs: [{ id: 2, salts: {} }] }],
    ["wrong types", { clock: { server: "1", local: null }, dcs: { 2: { keyId: 5, salts: [] } } }],
    ["salts of junk", { dcs: { 2: { keyId: "1", salts: [null, 5, [], [1], ["a", "b", "c"], [1, 2, {}]] } } }],
])("%s instead of a remembered state does no harm", async (_, remembered) => {
    const registry = new DcStateRegistry({ read: () => remembered, changed() {} });
    expect(registry.get(2, await keyOf(1)).salts.current(NOW)).toBeUndefined();
    expect(registry.clock.offset).toBe(0);
});
