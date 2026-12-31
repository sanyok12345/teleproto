import { expect, test } from "vitest";
import { ReceivedIds } from "../../../../teleproto/network/mtproto/clock/ReceivedIds";

const BASE = 7_000_000_000_000_000_000n;

function ids() {
    const received = new ReceivedIds();
    return { register: (offset: number) => received.register(BASE + BigInt(offset)), has: (offset: number) => received.has(BASE + BigInt(offset)), clear: () => received.clear() };
}

test("an ID is new once, also when it comes late", () => {
    const { register, has, clear } = ids();
    expect([5, 9, 7, 7, 5, 9, 1].map(register)).toEqual(["new", "new", "new", "repeated", "repeated", "repeated", "new"]);
    expect([1, 2, 5, 7, 9, 10].map(has)).toEqual([true, false, true, true, true, false]);
    clear();
    expect([has(5), register(5), register(5)]).toEqual([false, "new", "repeated"]);
});

test("the newest thousand are known at least, and what is older than all of them is refused", () => {
    const { register, has, clear } = ids();
    for (let i = 1; i <= 999; i++) register(i * 2);
    expect([1, 0, 1, 1997].map(register)).toEqual(["new", "forgotten", "repeated", "new"]);
    for (let i = 1000; i <= 1997; i++) register(i * 2);
    expect(register(1)).toBe("repeated");
    register(3996);
    expect([1, 1997, 2001, 2000].map(register)).toEqual(["forgotten", "forgotten", "new", "repeated"]);
    expect([1997, 1998, 3996].map(has)).toEqual([false, true, true]);
    clear();
    expect(register(1)).toBe("new");
});

test("any order of arrival gives the same answers as a plain list", () => {
    let seed = 7;
    const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
    const { register } = ids();
    let list: number[] = [];
    for (let i = 0; i < 20_000; i++) {
        const id = i + random(40) - 20;
        if (list.length === 2000) list = list.slice(1000);
        const expected = list.includes(id) ? "repeated" : list.length >= 1000 && id < list[0] ? "forgotten" : "new";
        expect(register(id)).toBe(expected);
        if (expected === "new") list.push(id);
        if (list.length > 1 && list[list.length - 2] > id) list.sort((a, b) => a - b);
    }
});
