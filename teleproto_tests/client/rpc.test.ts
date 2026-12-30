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
import { AuthorizationLostError } from "../../teleproto/network/session/Session";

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

test("the text of an unknown error stays as Telegram sent it", () => {
    const error = RPCMessageToError(new Api.RpcError({ errorCode: 400, errorMessage: "PRICE_$&_$$5_{2}" }), new Api.help.GetConfig());
    expect(error.message).toBe("400: PRICE_$&_$$5_{2} (caused by help.GetConfig)");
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
    await vi.advanceTimersByTimeAsync(1999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(response);
    expect(send).toHaveBeenCalledTimes(2);
    expect(cancel).not.toHaveBeenCalled();
});

const message = () =>
    new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "hi" });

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

test("a request is repeated every two seconds after a server error", async () => {
    expect(await sendTimes(message(), 500, "INTERNAL_ISSUE")).toEqual([0, 2, 4, 6, 8]);
    expect(await sendTimes(new Api.messages.CreateChat({ users: [], title: "x" }), 500, "INTERNAL_ISSUE")).toEqual([0, 2, 4, 6, 8]);
});

test.each([[500, "RANDOM_ID_DUPLICATE"], [-503, "Timeout"]])("a request that may have been done is not repeated after %i %s", async (code, name) => {
    for (const request of [message(), new Api.messages.CreateChat({ users: [], title: "x" }), new Api.updates.GetState()]) {
        expect(await sendTimes(request, code, name)).toEqual([0]);
    }
});

test("a pause outlives a reconnection and ends with the client", async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, send } = connected();
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const sender = client._sender as unknown as { userDisconnected: boolean };
    const flood = RPCMessageToError(new Api.RpcError({ errorCode: 420, errorMessage: "FLOOD_WAIT_50" }), message());
    send.mockImplementationOnce((state) => state.reject(flood));
    send.mockImplementationOnce((state) => state.resolve("sent"));
    const result = invoke(client, message());
    await vi.advanceTimersByTimeAsync(5000);
    sender.userDisconnected = true;
    await vi.advanceTimersByTimeAsync(5000);
    sender.userDisconnected = false;
    await vi.advanceTimersByTimeAsync(39_999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("sent");

    send.mockImplementationOnce((state) => state.reject(flood));
    send.mockImplementationOnce((state) => state.reject(new Error("disconnected")));
    const last = expect(invoke(client, message())).rejects.toThrow("disconnected");
    await vi.advanceTimersByTimeAsync(5500);
    client._destroyed = true;
    await vi.advanceTimersByTimeAsync(500);
    await last;
    expect(vi.getTimerCount()).toBe(0);
});

test("a request cancelled without a reason ends with that", async () => {
    const { client } = connected();
    const controller = new AbortController();
    const result = invoke(client, message(), undefined, undefined, { abortSignal: controller.signal }).catch((reason) => ({ reason }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(null);
    expect(await result).toEqual({ reason: null });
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
    for (const answer of [authorization, new Api.auth.LoginTokenSuccess({ authorization }), new Api.auth.SentCodeSuccess({ authorization })]) {
        const { client, send } = connected();
        send.mockImplementationOnce((state) => state.resolve(answer));
        await invoke(client, new Api.auth.ImportLoginToken({ token: Buffer.alloc(1) }));
        expect([client._selfInputPeer?.userId.toString(), client._bot, client._premium]).toEqual(["5", true, true]);
        send.mockImplementation(() => expect.fail("the account is known already"));
        expect((await client.getMe(true)).userId.toString()).toBe("5");
    }
});

const refusal = (errorCode: number, errorMessage: string) =>
    RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.help.GetConfig());

function answering(...answers: unknown[]) {
    const connection = connected();
    vi.spyOn(connection.client._log, "warn").mockImplementation(() => {});
    connection.send.mockImplementation((state) => {
        const answer = answers.shift();
        if (answer instanceof Error) state.reject(answer);
        else state.resolve(answer);
    });
    return connection;
}

test("a request for another data center is repeated after its authorization was lost", async () => {
    for (const lost of [refusal(401, "SESSION_EXPIRED"), new AuthorizationLostError("not imported")]) {
        for (const losses of [1, 9]) {
            const { client, send } = answering(...Array(losses).fill(lost), "ok");
            const release = vi.fn();
            const lease = vi.spyOn(client, "_leaseSender").mockImplementation(async () => {
                const sender = { userDisconnected: false, cancelRequest() {}, addStateToQueue };
                function addStateToQueue(state: RequestState) {
                    send(state);
                    sender.userDisconnected = true;
                }
                return { sender: sender as unknown as MTProtoSender, release };
            });
            const result = invoke(client, new Api.help.GetConfig(), 4);
            if (losses === 1) expect(await result).toBe("ok");
            else await expect(result).rejects.toBe(lost);
            const count = losses === 1 ? 2 : 5;
            expect([lease.mock.calls.length, release.mock.calls.length]).toEqual([count, count]);
        }
    }
});

test("only what the main connection left unanswered follows the account to its new data center", async () => {
    const nearest = new Api.NearestDc({ country: "NL", thisDc: 4, nearestDc: 4 });
    const lost = new Error("Disconnected");
    const refused = RPCMessageToError(new Api.RpcError({ errorCode: 400, errorMessage: "CHAT_INVALID" }), new Api.help.GetNearestDc());
    const ask = async (error: Error, hasOwnSender: boolean) => {
        const { client } = connected();
        const again = vi.fn((state: RequestState) => state.resolve(nearest));
        const addStateToQueue = (state: RequestState) => {
            client._sender = { addStateToQueue: again, cancelRequest() {} } as unknown as MTProtoSender;
            state.reject(error);
        };
        const sender = { addStateToQueue, cancelRequest() {} } as unknown as MTProtoSender;
        if (!hasOwnSender) client._sender = sender;
        const lease = hasOwnSender ? { sender, release() {} } : undefined;
        const outcome = await invoke(client, new Api.help.GetNearestDc(), undefined, lease as SessionLease).catch((e) => e);
        return [outcome, again.mock.calls.length];
    };
    expect(await ask(lost, false)).toEqual([nearest, 1]);
    expect(await ask(refused, false)).toEqual([refused, 0]);
    expect(await ask(lost, true)).toEqual([lost, 0]);
});

test("a send refused because of the one before it goes out again without using up an attempt", async () => {
    for (const refused of [refusal(400, "MSG_WAIT_FAILED"), refusal(-503, "MSG_WAIT_TIMEOUT")]) {
        const { client, send } = answering();
        const earlier = new Deferred<void>();
        send.mockImplementation((state) => {
            if (send.mock.calls.length > 1) return state.resolve("sent");
            state.after = { finished: earlier } as unknown as RequestState;
            state.reject(refused);
        });
        const result = invoke(client, message(), undefined, undefined, { maxRetryCount: 0 });
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(send).toHaveBeenCalledTimes(1);
        earlier.resolve();
        expect(await result).toBe("sent");
    }
});

test("a request that waits for a message of the caller is refused with the error of Telegram", async () => {
    const refused = refusal(-503, "MSG_WAIT_TIMEOUT");
    const { client, send } = answering(refused);
    await expect(invoke(client, message())).rejects.toBe(refused);
    expect(send).toHaveBeenCalledTimes(1);
});

test.each([["signup__6LcAAAAA-x_Y", "6LcAAAAA-x_Y"], ["signup__6LeAAAAA__z", "6LeAAAAA__z"]])("the CAPTCHA callback gets the key and the action of %s", async (challenge, key) => {
    const { client, send } = answering(refusal(403, `RECAPTCHA_CHECK_${challenge}`), "ok");
    const callback = vi.fn(async (_siteKey: string, _action?: string) => "token");
    client._reCaptchaCallback = callback;
    expect(await invoke(client, new Api.help.GetConfig())).toBe("ok");
    expect(callback.mock.calls).toEqual([[key, "signup"]]);
    expect(send.mock.calls[1][0].request).toBeInstanceOf(Api.InvokeWithReCaptcha);
});

test("another account does not go on from the state of the one before", async () => {
    const authorization = (id: number) => new Api.auth.Authorization({ user: new Api.User({ id: bigInt(id), accessHash: bigInt(1), self: true }) });
    for (const [next, isKept] of [[5, true], [6, false]] as const) {
        const { client, send } = answering(authorization(5), authorization(next));
        await invoke(client, new Api.auth.ImportLoginToken({ token: Buffer.alloc(1) }));
        const reset = vi.spyOn(client.updateManager, "reset");
        client._entityCache.add([new Api.User({ id: bigInt(9), accessHash: bigInt(1) })]);
        await invoke(client, new Api.auth.ImportLoginToken({ token: Buffer.alloc(1) }));
        expect([reset.mock.calls.length, client._entityCache.size > 0]).toEqual([isKept ? 0 : 1, isKept]);
        expect(send).toHaveBeenCalledTimes(2);
    }
});

test("a watched channel is polled on after another account has signed in", async () => {
    vi.useFakeTimers();
    const signIn = (id: number) => new Api.auth.Authorization({ user: new Api.User({ id: bigInt(id), accessHash: bigInt(1), self: true }) });
    const channel = new Api.InputPeerChannel({ channelId: bigInt(7), accessHash: bigInt(3) });
    let polls = 0;
    const { client, send } = connected();
    let account = 5;
    send.mockImplementation((state) => {
        const { className } = state.request as { className: string };
        if (className === "auth.ImportLoginToken") return state.resolve(signIn(account));
        if (className === "updates.GetState") return state.resolve(new Api.updates.State({ pts: 1, qts: 0, date: 1, seq: 0, unreadCount: 0 }));
        if (className !== "updates.GetChannelDifference") return state.reject(refusal(400, "METHOD_INVALID"));
        polls++;
        state.resolve(new Api.updates.ChannelDifferenceEmpty({ final: true, pts: 10, timeout: 1 }));
    });
    const token = () => new Api.auth.ImportLoginToken({ token: Buffer.alloc(1) });
    client.updateManager.start();
    await invoke(client, token());
    const stop = client.updates.watch(channel, () => {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(polls).toBeGreaterThan(3);
    account = 6;
    await invoke(client, token());
    polls = 0;
    await vi.advanceTimersByTimeAsync(5000);
    expect([polls > 3, client.updates.watched]).toEqual([true, ["7"]]);
    stop();
    client.updateManager.stop();
});

test("a login lost while running is reported once", async () => {
    for (const [code, name, isLost] of [[401, "SESSION_REVOKED", true], [401, "ACTIVE_USER_REQUIRED", false], [406, "AUTH_KEY_DUPLICATED", true], [401, "SESSION_PASSWORD_NEEDED", false], [500, "INTERNAL", false]] as const) {
        const { client } = answering();
        const reported = vi.fn(async () => {});
        client.onError = reported;
        client.updateManager.wasSignedIn = true;
        expect(client.updates._suspendAuthorization(refusal(code, name))).toBe(isLost);
        client.updates._suspendAuthorization(refusal(code, name));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reported).toHaveBeenCalledTimes(isLost ? 1 : 0);
    }
});

test("a chat named inside the answer of a request is remembered", async () => {
    const joined = new Api.Channel({ id: bigInt(7), accessHash: bigInt(3), title: "x", photo: new Api.ChatPhotoEmpty(), date: 1 });
    const updates = new Api.Updates({ updates: [], users: [], chats: [joined], date: 1, seq: 0 });
    const { client } = answering(new Api.messages.InvitedUsers({ updates, missingInvitees: [] }));
    await invoke(client, new Api.help.GetConfig());
    expect(client._entityCache.size).toBe(1);
});
