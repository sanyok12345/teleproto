import { getEventListeners } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { RpcCallControl } from "../../../teleproto/client/rpc/RpcCallControl";

afterEach(() => void vi.useRealTimers());

test("ordinary RPC waits reuse the promise and expose a stable per-call signal", async () => {
    const call = new RpcCallControl({});
    const result = Promise.resolve(42);
    call.check();
    expect(call.wait(result)).toBe(result);
    expect(call.signal).toBe(call.signal);
    expect(call.signal).not.toBe(new RpcCallControl({}).signal);
    await expect(call.wait(42)).resolves.toBe(42);
    expect(getEventListeners(call.signal, "abort")).toHaveLength(0);
});

test.each([
    { dcId: 0 }, { maxRetryCount: -1 }, { timeout: 0 }, { timeout: 2147483648 }, { floodSleepThreshold: 1.5 },
])("invalid options %j do not install cancellation handlers", (options) => {
    const { signal } = new AbortController();
    expect(() => new RpcCallControl({ ...options, abortSignal: signal })).toThrow(RangeError);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
});

test("successful and failed waits remove abort handlers before resuming the caller", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const call = new RpcCallControl({ abortSignal: parent.signal, timeout: 100 });
    await expect(call.wait(Promise.resolve(7))).resolves.toBe(7);
    expect(getEventListeners(call.signal, "abort")).toHaveLength(0);
    const error = new Error("offline");
    await expect(call.wait(Promise.reject(error))).rejects.toBe(error);
    expect(getEventListeners(call.signal, "abort")).toHaveLength(0);
    call.dispose();
    expect(getEventListeners(parent.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
});

test("a call sleeps to the end or until it is aborted", async () => {
    vi.useFakeTimers();
    const parent = new AbortController();
    const call = new RpcCallControl({ abortSignal: parent.signal });
    const whole = call.sleep(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(whole).resolves.toBeUndefined();
    const reason = new Error("stop");
    const cut = expect(call.sleep(1000)).rejects.toBe(reason);
    parent.abort(reason);
    await cut;
    expect(vi.getTimerCount()).toBe(0);
});
