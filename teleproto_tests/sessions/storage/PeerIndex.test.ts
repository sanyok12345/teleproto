import { afterEach, expect, test, vi } from "vitest";
import type { JsonStore } from "../../../teleproto/sessions/storage/JsonStore";
import { PeerIndex } from "../../../teleproto/sessions/storage/PeerIndex";
import { USERNAME } from "../../../teleproto/sessions/storage/peerRow";

afterEach(() => {
    vi.useRealTimers();
});

function folder(names: Record<string, string>, searchMs = 0) {
    const keys = vi.fn(() => {
        vi.advanceTimersByTime(searchMs);
        return Object.keys(names).map((id) => "bot:" + id);
    });
    const get = (key: string) => [key.slice(4), "1", names[key.slice(4)], null, ""];
    const index = new PeerIndex({ keys, get, version: () => undefined } as unknown as JsonStore, "bot:");
    return { keys, idOf: (name: string) => index.find(USERNAME, name)?.[0] };
}

test("a folder that takes long to search is searched only from time to time", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const names: Record<string, string> = { 1: "first" };
    const { keys, idOf } = folder(names, 100);
    expect([idOf("first"), idOf("nobody"), idOf("nobody")]).toEqual(["1", undefined, undefined]);
    expect(keys).toHaveBeenCalledTimes(1);
    names[2] = "second";
    expect(idOf("second")).toBeUndefined();
    vi.advanceTimersByTime(2000);
    expect(idOf("second")).toBe("2");
});

test("a small folder is searched for every unknown name", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const names: Record<string, string> = { 1: "first" };
    const { idOf } = folder(names, 1);
    expect(idOf("second")).toBeUndefined();
    names[2] = "second";
    expect(idOf("second")).toBe("2");
});
