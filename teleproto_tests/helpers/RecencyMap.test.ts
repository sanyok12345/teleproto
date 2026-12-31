import { expect, test } from "vitest";
import { RecencyMap } from "../../teleproto/extensions/RecencyMap";

const mapOf = (letters: string) => {
    const map = new RecencyMap<number>();
    for (const letter of letters) map.set(letter, 1);
    return map;
};
const keysOf = (map: RecencyMap<number>) => Array.from(map, ([key]) => key).join("");

test("goes from the least to the most recently used key", () => {
    const map = mapOf("abcd");
    map.renew("b");
    map.set("a", 2);
    map.renew("a");
    map.renew("unknown");
    expect([keysOf(map), map.get("a"), map.get("unknown"), map.size]).toEqual(["cdba", 2, undefined, 4]);
    expect([map.delete("d"), map.delete("d"), map.delete("a"), map.delete("c"), keysOf(map)]).toEqual([true, false, true, true, "b"]);
    map.set("e", 1);
    expect(keysOf(map)).toBe("be");
    map.clear();
    map.set("f", 1);
    expect([keysOf(map), map.size]).toEqual(["f", 1]);
});

test("keys may be deleted on the way through the map", () => {
    const map = mapOf("abcd");
    for (const [key] of map) if (key !== "c") map.delete(key);
    expect([keysOf(map), map.size]).toEqual(["c", 1]);
});

test("lets go of the least recently used key first", () => {
    const map = mapOf("abc");
    map.renew("a");
    map.deleteOldest();
    expect(keysOf(map)).toBe("ca");
    map.clear();
    map.deleteOldest();
    expect(map.size).toBe(0);
});
