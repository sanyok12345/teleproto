import { getEventListeners } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import { RpcCallControl } from "../../teleproto/client/rpc/RpcCallControl";
import { invoke } from "../../teleproto/client/rpc/invoke";
import Deferred from "../../teleproto/extensions/Deferred";
import type { MTProtoSender, RequestState } from "../../teleproto/network";
import type { SessionLease } from "../../teleproto/network/dc/SessionPool";
import { RPCMessageToError } from "../../teleproto/errors";

function connected() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const send = vi.fn<(state: RequestState) => void>();
    const cancel = vi.fn((state: RequestState, reason: unknown) => state.reject(reason));
    client._sender = { addStateToQueue: send, cancelRequest: cancel } as unknown as MTProtoSender;
    client._connectedDeferred.resolve();
    return { client, send, cancel };
}

afterEach(() => {
    vi.useRealTimers();
});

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
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const response = new Api.NearestDc({ country: "US", thisDc: 1, nearestDc: 2 });
    send.mockImplementationOnce((state) => state.reject({ errorMessage: "RPC_CALL_FAIL" }));
    send.mockImplementationOnce((state) => state.resolve(response));
    const result = invoke(client, new Api.help.GetNearestDc(), undefined, undefined, { maxRetryCount: 1 });
    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(response);
    expect(send).toHaveBeenCalledTimes(2);
    expect(cancel).not.toHaveBeenCalled();
});

const message = () =>
    new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "hi" });
const click = () =>
    new Api.messages.GetBotCallbackAnswer({ peer: new Api.InputPeerSelf(), msgId: 1 });
const inline = () =>
    new Api.messages.GetInlineBotResults({ bot: new Api.InputUserSelf(), peer: new Api.InputPeerSelf(), query: "", offset: "" });

async function sendTimes(request: Api.AnyRequest, errorCode: number, errorMessage: string) {
    vi.useFakeTimers({ now: 0 });
    const connection = connected();
    vi.spyOn(connection.client._log, "warn").mockImplementation(() => {});
    const times: number[] = [];
    const bytes = new Set<string>();
    connection.send.mockImplementation((state) => {
        times.push(Date.now() / 1000);
        bytes.add(state.request.getBytes().toString("hex"));
        state.reject(RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), state.request as Api.AnyRequest));
    });
    const result = expect(invoke(connection.client, request)).rejects.toMatchObject({ errorMessage });
    await vi.runAllTimersAsync();
    await result;
    expect(bytes.size).toBe(1);
    return times;
}

test.each([
    [500, "INTERNAL_ISSUE"], [500, "RANDOM_ID_DUPLICATE"], [-503, "Timeout"],
])("the same request is repeated with growing pauses after %i %s", async (code, name) => {
    expect(await sendTimes(message(), code, name)).toEqual([0, 1, 3, 7, 15]);
});

test("a request with side effects at a bot is not repeated after a timeout", async () => {
    expect(await sendTimes(click(), -503, "Timeout")).toEqual([0]);
    expect(await sendTimes(inline(), -503, "Timeout")).toEqual([0]);
    expect(await sendTimes(new Api.InvokeWithoutUpdates({ query: click() }), -503, "Timeout")).toEqual([0]);
    expect(await sendTimes(click(), 500, "INTERNAL_ISSUE")).toHaveLength(5);
});

test("a pause before the next attempt ends with the connection", async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, send } = connected();
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const sender = client._sender as unknown as { userDisconnected: boolean };
    const flood = RPCMessageToError(new Api.RpcError({ errorCode: 420, errorMessage: "FLOOD_WAIT_50" }), message());
    const closed = new Error("disconnected");
    send.mockImplementation((state) => state.reject(sender.userDisconnected ? closed : flood));
    const result = expect(invoke(client, message())).rejects.toBe(closed);
    await vi.advanceTimersByTimeAsync(5500);
    expect(send).toHaveBeenCalledTimes(1);
    sender.userDisconnected = true;
    await vi.advanceTimersByTimeAsync(500);
    await result;
    expect(vi.getTimerCount()).toBe(0);
});

test("a refused request is not repeated", async () => {
    expect(await sendTimes(message(), 400, "PEER_ID_INVALID")).toEqual([0]);
});

test("an RPC deadline cancels the pending request once and releases dependent requests", async () => {
    vi.useFakeTimers();
    const { client, send, cancel } = connected();
    const result = invoke(client, new Api.help.GetConfig(), undefined, undefined, { timeout: 100 });
    const failed = expect(result).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(99);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    const state = send.mock.calls[0][0];
    expect(send).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(state, expect.objectContaining({ name: "TimeoutError" }));
    await expect(state.finished.promise).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
});

test("cancelling during retry sleep clears both timers and prevents resending", async () => {
    vi.useFakeTimers();
    const { client, send } = connected();
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    send.mockImplementation((state) => state.reject({ errorMessage: "RPC_CALL_FAIL" }));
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

test.each(["before", "during"])("cancelling %s sender acquisition releases the lease once", async (when) => {
    const { client, send } = connected();
    const lease = new Deferred<SessionLease>();
    const release = vi.fn();
    vi.spyOn(client, "_leaseSender").mockReturnValue(lease.promise);
    const parent = new AbortController();
    const result = invoke(client, new Api.help.GetConfig(), 2, undefined, { abortSignal: parent.signal });
    const sender = client._sender!;
    if (when === "before") {
        parent.abort();
        await expect(result).rejects.toBe(parent.signal.reason);
        lease.resolve({ sender, release });
        await lease.promise;
    } else {
        lease.resolve({ sender, release });
        await lease.promise;
        parent.abort();
        await expect(result).rejects.toBe(parent.signal.reason);
    }
    expect(release).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
});

test("affected messages count in the update sequence of their chat", async () => {
    const { client, send } = connected();
    const affected = vi.spyOn(client.updateManager, "applyAffected").mockImplementation(() => {});
    const id = { accessHash: bigInt(1) };
    const channel = new Api.InputPeerChannel({ channelId: bigInt(7), ...id });
    const user = new Api.InputPeerUser({ userId: bigInt(7), ...id });
    const run = (request: Api.AnyRequest, ptsCount: number) => {
        send.mockImplementationOnce((state) => state.resolve(new Api.messages.AffectedHistory({ pts: 50, ptsCount, offset: 0 })));
        return invoke(client, request);
    };
    await run(new Api.messages.UnpinAllMessages({ peer: channel }), 2);
    await run(new Api.messages.UnpinAllMessages({ peer: user }), 3);
    await run(new Api.channels.DeleteMessages({ channel: new Api.InputChannel({ channelId: bigInt(7), ...id }), id: [1] }), 4);
    await run(new Api.messages.UnpinAllMessages({ peer: channel }), 0);
    await run(new Api.InvokeWithoutUpdates({ query: new Api.messages.UnpinAllMessages({ peer: channel }) }), 5);
    await run(new Api.messages.DeleteSavedHistory({ peer: channel, maxId: 0 }), 6);
    await run(new Api.messages.DeleteSavedHistory({ parentPeer: channel, peer: user, maxId: 0 }), 7);
    expect(affected.mock.calls).toEqual([[50, 2, "7"], [50, 3, undefined], [50, 4, "7"], [50, 5, "7"], [50, 6, undefined], [50, 7, "7"]]);
});

test("every way to sign in tells whose account it is", async () => {
    const user = new Api.User({ id: bigInt(5), accessHash: bigInt(1), bot: true, premium: true, self: true });
    const authorization = new Api.auth.Authorization({ user });
    for (const answer of [authorization, new Api.auth.LoginTokenSuccess({ authorization })]) {
        const { client, send } = connected();
        send.mockImplementationOnce((state) => state.resolve(answer));
        await invoke(client, new Api.auth.ImportLoginToken({ token: Buffer.alloc(1) }));
        expect([client._selfInputPeer?.userId.toString(), client._bot, client._premium]).toEqual(["5", true, true]);
        send.mockImplementation(() => expect.fail("the account is known already"));
        expect((await client.getMe(true)).userId.toString()).toBe("5");
    }
});
