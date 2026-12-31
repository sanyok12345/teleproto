import { getEventListeners } from "node:events";
import { expect, test } from "vitest";
import { untilAborted } from "../../teleproto/extensions/untilAborted";

test("a wait ends as its promise does and removes its listener", async () => {
    const { signal } = new AbortController();
    const failure = new Error("offline");
    expect(await untilAborted(Promise.resolve(7), signal)).toBe(7);
    await expect(untilAborted(Promise.reject(failure), signal)).rejects.toBe(failure);
    expect(await untilAborted(7)).toBe(7);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
});

test("an aborted wait ends with the reason and ignores the late answer", async () => {
    const reason = new Error("cancelled");
    await expect(untilAborted(Promise.reject(new Error("offline")), AbortSignal.abort(reason))).rejects.toBe(reason);
    const controller = new AbortController();
    let refuse!: (error: Error) => void;
    const waiting = untilAborted(new Promise((_, reject) => (refuse = reject)), controller.signal);
    controller.abort(reason);
    refuse(new Error("late"));
    await expect(waiting).rejects.toBe(reason);
});
