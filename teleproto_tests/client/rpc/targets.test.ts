import { afterEach, expect, test, vi } from "vitest";
import { Api, TelegramClient } from "../../../teleproto";
import { invoke } from "../../../teleproto/client/rpc/invoke";
import Deferred from "../../../teleproto/extensions/Deferred";
import type { MTProtoSender, RequestState } from "../../../teleproto/network";
import { SessionReplacedError } from "../../../teleproto/network/session/SessionStopped";
import { MemorySession } from "../../../teleproto/sessions";
import { connected, message, refusal, startMove } from "./connected";

afterEach(() => void vi.useRealTimers());

const NOT_CONNECTED = "Cannot send requests while disconnected";
const question = () => new Api.help.GetNearestDc();

function slotOf(client: TelegramClient, answer: (state: RequestState) => void) {
    const slot = { addStateToQueue: vi.fn(answer), cancelRequest: vi.fn() };
    return { slot, opened: vi.spyOn(client._network, "getSession").mockReturnValue(slot as never) };
}

const mainThat = (addStateToQueue: (state: RequestState) => void) => ({ addStateToQueue, cancelRequest() {} }) as unknown as MTProtoSender;

test("a client that never connected, or has stopped, refuses requests at once", async () => {
    const fresh = new TelegramClient(new MemorySession(), 1, "hash", {});
    await expect(invoke(fresh, question())).rejects.toThrow(NOT_CONNECTED);
    const { client } = connected();
    Object.assign(client._sender!, { userDisconnected: true });
    await expect(invoke(client, question())).rejects.toThrow(NOT_CONNECTED);
    const lease = { sender: client._sender!, release() {} };
    await expect(invoke(client, question(), undefined, lease)).rejects.toThrow(NOT_CONNECTED);
});

test("a request with the number of a data center waits for the first connection", async () => {
    const { client } = connected();
    client._connectedDeferred = new Deferred();
    const { opened } = slotOf(client, (state) => state.resolve("answer"));
    const answer = invoke(client, question(), 4);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(opened).not.toHaveBeenCalled();
    client._connectedDeferred.resolve();
    expect(await answer).toBe("answer");
    expect(opened.mock.calls).toEqual([[4]]);
});

test("a request goes to the main session that is there when it is sent, also after a move", async () => {
    vi.useFakeTimers();
    const { client, send } = connected();
    send.mockImplementationOnce((state) => state.reject(refusal(420, "FLOOD_WAIT_5")));
    const waiting = invoke(client, message());
    await vi.advanceTimersByTimeAsync(1000);
    const next = vi.fn((state: RequestState) => state.resolve("sent"));
    startMove(client, 4, () => mainThat(next), 10_000);
    const asked = invoke(client, question());
    await vi.advanceTimersByTimeAsync(8000);
    expect([send.mock.calls.length, next.mock.calls.length]).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await Promise.all([waiting, asked])).toEqual(["sent", "sent"]);
});

test("what a replaced session leaves unanswered goes to the one in its place, a refusal does not", async () => {
    const lost = new SessionReplacedError("moved");
    const refused = refusal(400, "CHAT_INVALID");
    const ask = async (error: Error, hasOwnSender: boolean) => {
        const { client } = connected();
        const again = vi.fn((state: RequestState) => state.resolve("answer"));
        const sender = mainThat((state) => {
            client._sender = mainThat(again);
            state.reject(error);
        });
        if (!hasOwnSender) client._sender = sender;
        const outcome = await invoke(client, question(), undefined, hasOwnSender ? sender : undefined).catch((reason) => reason);
        return [outcome, again.mock.calls.length];
    };
    expect(await ask(lost, false)).toEqual(["answer", 1]);
    expect(await ask(refused, false)).toEqual([refused, 0]);
    expect(await ask(lost, true)).toEqual([lost, 0]);
    expect(await ask(new Error("Disconnected"), false)).toEqual([new Error("Disconnected"), 0]);
});

test("a request that waits is not sent to another data center after the client was stopped", async () => {
    vi.useFakeTimers();
    const { client } = connected();
    const { opened } = slotOf(client, (state) => state.reject(refusal(420, "FLOOD_WAIT_5")));
    const refused = expect(invoke(client, question(), 4)).rejects.toThrow(NOT_CONNECTED);
    await vi.advanceTimersByTimeAsync(1000);
    client._mainConnection.stop();
    Object.assign(client._sender!, { userDisconnected: true });
    await vi.advanceTimersByTimeAsync(4000);
    await refused;
    expect(opened).toHaveBeenCalledTimes(1);
});

test("a request that waits survives a restart of its client, but not a new main session after a stop", async () => {
    vi.useFakeTimers();
    for (const isSame of [true, false]) {
        const { client, send } = connected();
        send.mockImplementationOnce((state) => state.reject(refusal(420, "FLOOD_WAIT_5")));
        send.mockImplementation((state) => state.resolve("sent"));
        const outcome = invoke(client, message()).catch((error) => error.message);
        await vi.advanceTimersByTimeAsync(1000);
        client._mainConnection.stop();
        if (!isSame) client._sender = mainThat((state) => state.resolve("sent by somebody else"));
        await vi.advanceTimersByTimeAsync(4000);
        expect(await outcome).toEqual(isSame ? "sent" : expect.stringContaining(NOT_CONNECTED));
    }
});

test("a request cancelled while its session is looked for is never sent", async () => {
    const { client, send } = connected();
    const controller = new AbortController();
    const main = client._sender!;
    startMove(client, 4, () => main, 5);
    const cancelled = expect(invoke(client, question(), undefined, undefined, { abortSignal: controller.signal })).rejects.toThrow("enough");
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(new Error("enough"));
    await cancelled;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(send).not.toHaveBeenCalled();
});
