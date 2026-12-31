import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readConnectionState } from "../../teleproto/client/connection/readConnectionState";

const NOW = 1_800_000_000;
const YEAR = 366 * 24 * 3600;

beforeEach(() => void vi.useFakeTimers({ now: NOW * 1000 }));
afterEach(() => void vi.useRealTimers());

test("a saved state is read as it was written", () => {
    const saved = { clock: { server: NOW - 2, local: NOW }, dcs: { 2: { keyId: "77", salts: [[NOW, NOW + 3600, "-9223372036854775808"]] } } };
    expect(readConnectionState(JSON.parse(JSON.stringify(saved)))).toEqual({
        clock: { server: NOW - 2, local: NOW },
        dcs: [{ dcId: 2, keyId: "77", salts: [{ validSince: NOW, validUntil: NOW + 3600, salt: -(2n ** 63n) }] }],
    });
});

test.each([
    ["nothing", undefined],
    ["a text", "abc"],
    ["other parts", { clock: [NOW, NOW], dcs: [{ id: 2, salts: {} }] }],
    ["wrong types", { clock: { server: "1", local: null }, dcs: { 2: { keyId: 5, salts: [] } } }],
])("%s instead of a saved state is no state", (_, value) => {
    expect(readConnectionState(value)).toEqual({ clock: undefined, dcs: [] });
});

test("salts that are none are left out", () => {
    const salts = [null, 5, [], [1], ["a", "b", "c"], [1, 2, {}], [1, 2, "3"], [1, 2, "9999999999999999999"]];
    const [{ salts: read }] = readConnectionState({ dcs: { 2: { keyId: "1", salts } } }).dcs;
    expect(read.map(({ salt }) => salt)).toEqual([3n, BigInt.asIntN(64, 9999999999999999999n)]);
});

test("a clock that cannot be right is ignored", () => {
    const impossible = [{ server: 5, local: 5 }, { server: 1e300, local: 0 }, { server: NOW, local: NOW - 2 * YEAR }, { server: 2 ** 31 + 1, local: NOW }];
    for (const clock of impossible) expect(readConnectionState({ clock }).clock).toBeUndefined();
});
