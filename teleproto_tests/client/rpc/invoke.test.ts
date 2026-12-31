import { afterEach, expect, test, vi } from "vitest";
import { Api } from "../../../teleproto";
import { invoke } from "../../../teleproto/client/rpc/invoke";
import { connected, message, refusal } from "./connected";

afterEach(() => void vi.useRealTimers());

test("an already aborted request never reaches the queue", async () => {
    vi.useFakeTimers();
    const { client, send } = connected();
    const reason = new Error("cancelled");
    const options = { abortSignal: AbortSignal.abort(reason), timeout: 100 };
    await expect(invoke(client, new Api.help.GetConfig(), undefined, undefined, options)).rejects.toBe(reason);
    expect(send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
});

test("a transient failure can retry once with a fresh response promise", async () => {
    vi.useFakeTimers();
    const { client, send, cancel } = connected();
    const response = new Api.NearestDc({ country: "US", thisDc: 1, nearestDc: 2 });
    send.mockImplementationOnce((state) => state.reject(refusal(500, "RPC_CALL_FAIL")));
    send.mockImplementationOnce((state) => state.resolve(response));
    const result = invoke(client, new Api.help.GetNearestDc(), undefined, undefined, { maxRetryCount: 1 });
    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(response);
    expect(send).toHaveBeenCalledTimes(2);
    expect(cancel).not.toHaveBeenCalled();
});

test("a request cancelled without a reason ends with that", async () => {
    const { client } = connected();
    const controller = new AbortController();
    const result = invoke(client, message(), undefined, undefined, { abortSignal: controller.signal }).catch((reason) => ({ reason }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(null);
    expect(await result).toEqual({ reason: null });
});

test("an RPC deadline cancels the pending request once and releases those that follow it", async () => {
    vi.useFakeTimers();
    const { client, send, cancel } = connected();
    const failed = expect(invoke(client, message(), undefined, undefined, { timeout: 100 })).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(0);
    const followers = Array.from({ length: 10 }, () => invoke(client, message()));
    await vi.advanceTimersByTimeAsync(99);
    expect([cancel.mock.calls.length, send.mock.calls.length]).toEqual([0, 10]);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    const state = send.mock.calls[0][0];
    expect(cancel).toHaveBeenCalledExactlyOnceWith(state, expect.objectContaining({ name: "TimeoutError" }));
    await expect(state.finished.promise).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(11);
    for (const [follower] of send.mock.calls.slice(1)) follower.resolve("sent");
    expect(await Promise.all(followers)).toEqual(Array(10).fill("sent"));
    expect(vi.getTimerCount()).toBe(0);
});

test("cancelling during retry sleep clears both timers and prevents resending", async () => {
    vi.useFakeTimers();
    const { client, send } = connected();
    send.mockImplementation((state) => state.reject(refusal(500, "RPC_CALL_FAIL")));
    const parent = new AbortController();
    const options = { abortSignal: parent.signal, timeout: 5000, maxRetryCount: 1 };
    const result = invoke(client, new Api.help.GetConfig(), undefined, undefined, options);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(2);
    const reason = new Error("stop");
    parent.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
});
