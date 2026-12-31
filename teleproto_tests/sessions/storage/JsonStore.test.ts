import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { open } from "../../../teleproto/platform/storage/browser";
import { JsonStore } from "../../../teleproto/sessions/storage/JsonStore";
import { PeerIndex } from "../../../teleproto/sessions/storage/PeerIndex";
import { USERNAME } from "../../../teleproto/sessions/storage/peerRow";

const values = new Map<string, string>();
const localStorage = {
    get length() {
        return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
};

beforeEach(() => {
    values.clear();
    vi.stubGlobal("localStorage", localStorage);
});
afterEach(() => void vi.unstubAllGlobals());

test("a browser keeps the same values, and names are found whoever saved them", () => {
    const store = new JsonStore(open("bot"));
    const index = new PeerIndex(store, "bot:");
    expect([store.set("bot:dcId", 2), store.set("bot:dcId", 2), store.set("bot:authKey", undefined)]).toEqual([true, false, true]);
    expect(index.find(USERNAME, "ann")).toBeUndefined();
    values.set("bot:7", '["7","1","ann",null,"Ann"]');
    expect(index.find(USERNAME, "ann")?.[0]).toBe("7");
    values.set("bot:7", '["7","1",null,null,"Ann"]');
    expect(index.find(USERNAME, "ann")).toBeUndefined();
    values.set("other", "not JSON");
    expect([store.keys("bot:").length, store.get("other"), store.get("bot:authKey"), store.get("nothing")]).toEqual([3, "not JSON", "undefined", null]);
    expect([store.set("bot:7", ["7"], false), store.set("bot:7", ["7"], false)]).toEqual([true, false]);
    values.set("bot:7", "from another tab");
    expect(store.set("bot:7", ["7"], false)).toBe(true);
    store.remove("bot:dcId");
    expect([...values.keys()]).toEqual(["bot:authKey", "bot:7", "other"]);
});

test("a value that was saved is not read again, a login always is", () => {
    const area = open("bot");
    const store = new JsonStore(area);
    const save = () => [store.set("bot:7", ["7"], false), store.set("bot:dcId", 2)];
    expect(save()).toEqual([true, true]);
    const read = vi.spyOn(area, "get");
    expect(save()).toEqual([false, false]);
    expect(read.mock.calls).toEqual([["bot:dcId"]]);
});
