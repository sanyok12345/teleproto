import { afterEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import { invoke } from "../../../../teleproto/client/rpc/invoke";
import { RPCMessageToError } from "../../../../teleproto/errors";
import type { MTProtoSender, RequestState } from "../../../../teleproto/network";
import { connected, message, refusal } from "../connected";

afterEach(() => void vi.useRealTimers());

async function sendTimes(errorCode: number, errorMessage: string, options: { request?: Api.AnyRequest; client?: object; call?: Api.ApiCallOptions } = {}) {
    vi.useFakeTimers({ now: 0 });
    const { client, send } = connected();
    Object.assign(client, options.client);
    const times: number[] = [];
    const bytes = new Set<string>();
    send.mockImplementation((state) => {
        times.push(Date.now() / 1000);
        bytes.add(state.request.getBytes().toString("hex"));
        state.reject(RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), state.request as Api.AnyRequest));
    });
    const result = expect(invoke(client, options.request ?? message(), undefined, undefined, options.call)).rejects.toMatchObject({ errorMessage });
    await vi.runAllTimersAsync();
    await result;
    expect(bytes.size).toBe(1);
    return times;
}

const everySecond = Array.from({ length: 61 }, (_, second) => second);

test.each([
    [500, "INTERNAL_ISSUE", [0, 1, 3, 7, 15, 31]],
    [-503, "Timeout", [0, 1, 3, 7, 15, 31]],
    [-1, "UNKNOWN", [0, 1, 3, 7, 15, 31]],
    [420, "ADDRESS_INVALID", [0, 1, 3, 7, 15, 31]],
    [500, "WORKER_BUSY_TOO_LONG_RETRY", everySecond],
    [420, "FLOOD_SKIP_FAILED_WAIT", everySecond],
])("after %i %s a request is sent again until its pauses pass a minute", async (code, name, times) => {
    expect(await sendTimes(code, name)).toEqual(times);
});

test("the requests of a bot are given up earlier, but not before the fifth time", async () => {
    expect(await sendTimes(500, "INTERNAL_ISSUE", { client: { _bot: true } })).toEqual([0, 1, 3, 7, 15]);
});

test("a program that says how often a request may be sent gets that", async () => {
    expect(await sendTimes(500, "INTERNAL_ISSUE", { client: { _requestRetries: 3 } })).toEqual([0, 1, 3]);
    expect(await sendTimes(420, "FLOOD_WAIT_1", { client: { _requestRetries: 3 } })).toEqual([0, 1, 2]);
    expect(await sendTimes(500, "INTERNAL_ISSUE", { client: { _requestRetries: 3 }, call: { maxRetryCount: 0 } })).toEqual([0]);
    expect(await sendTimes(500, "INTERNAL_ISSUE", { call: { maxRetryCount: 9 } })).toEqual([0, 1, 3, 7, 15, 31, 63, 127, 191, 255]);
});

test("a wait Telegram asks for is slept through up to the threshold", async () => {
    expect(await sendTimes(420, "FLOOD_WAIT_50")).toEqual([0, 50, 100, 150, 200]);
    expect(await sendTimes(420, "FLOOD_WAIT_10")).toEqual([0, 10, 20, 30, 40, 50, 60]);
    expect(await sendTimes(420, "2FA_CONFIRM_WAIT_60")).toEqual([0, 60, 120, 180, 240]);
    expect(await sendTimes(420, "FLOOD_WAIT_0", { call: { maxRetryCount: 2 } })).toEqual([0, 1, 2]);
    for (const name of ["FLOOD_WAIT_61", "2FA_CONFIRM_WAIT_86400", "TAKEOUT_INIT_DELAY_86400"]) expect(await sendTimes(420, name)).toEqual([0]);
    expect(await sendTimes(420, "FLOOD_WAIT_5", { client: { floodSleepThreshold: 0 } })).toEqual([0]);
    expect(await sendTimes(420, "FLOOD_WAIT_5", { client: { floodSleepThreshold: 0 }, call: { floodSleepThreshold: 5, maxRetryCount: 1 } })).toEqual([0, 5]);
});

test("a question to a bot that did not answer in time is not repeated", async () => {
    const press = new Api.messages.GetBotCallbackAnswer({ peer: new Api.InputPeerSelf(), msgId: 1 });
    for (const request of [press, new Api.InvokeWithoutUpdates({ query: press })]) expect(await sendTimes(-503, "Timeout", { request })).toEqual([0]);
    expect(await sendTimes(500, "INTERNAL_ISSUE", { request: press })).toEqual([0, 1, 3, 7, 15, 31]);
});

test.each([[500, "RANDOM_ID_DUPLICATE"], [420, "SLOWMODE_WAIT_5"], [400, "PEER_ID_INVALID"], [400, "MSG_WAIT_FAILED"], [501, "NOT_IMPLEMENTED"]])("%i %s is the final answer", async (code, name) => {
    expect(await sendTimes(code, name)).toEqual([0]);
});

test("a wait that is asked for a poll of a channel pauses the poller and reaches it", async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, send } = connected();
    const handle = vi.spyOn(client.updateManager, "handleChannelFloodWait").mockReturnValue(true);
    const refused = refusal(420, "FLOOD_WAIT_5");
    send.mockImplementation((state) => state.reject(refused));
    const request = new Api.updates.GetState();
    await expect(invoke(client, request)).rejects.toBe(refused);
    expect([handle.mock.calls, send.mock.calls.length]).toEqual([[[request, 5]], 1]);
});

test("a pause outlives a reconnection and ends with the client", async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, send } = connected();
    const sender = client._sender as unknown as { userDisconnected: boolean };
    const flood = refusal(420, "FLOOD_WAIT_50");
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

test("a request whose login elsewhere was lost is repeated with growing pauses", async () => {
    const outcome = async (losses: number) => {
        vi.useFakeTimers({ now: 0 });
        const { client } = connected();
        const lost = Object.assign(refusal(401, "SESSION_EXPIRED"), { isTemporary: true });
        const times: number[] = [];
        const addStateToQueue = (state: RequestState) => {
            times.push(Date.now() / 1000);
            if (times.length > losses) state.resolve("ok");
            else state.reject(lost);
        };
        vi.spyOn(client._network, "getSession").mockImplementation(() => ({ addStateToQueue, cancelRequest() {} }) as never);
        const result = invoke(client, new Api.help.GetConfig(), 4).catch((error) => error.errorMessage);
        await vi.runAllTimersAsync();
        return [await result, times];
    };
    expect(await outcome(2)).toEqual(["ok", [0, 1, 3]]);
    expect(await outcome(9)).toEqual(["SESSION_EXPIRED", [0, 1, 3, 7, 15, 31]]);
});

test("a program that brought its own connection learns at once that its login is lost", async () => {
    const refused = Object.assign(refusal(401, "SESSION_EXPIRED"), { isTemporary: true });
    const { client } = connected();
    const sender = { cancelRequest() {}, addStateToQueue: (state: RequestState) => state.reject(refused) } as unknown as MTProtoSender;
    await expect(invoke(client, new Api.help.GetConfig(), undefined, sender)).rejects.toBe(refused);
});
