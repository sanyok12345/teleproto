import { getEventListeners } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { Api, TelegramClient } from "../../teleproto";
import { MediaAbortError, RPCMessageToError } from "../../teleproto/errors";
import type { RequestState } from "../../teleproto/network";
import { SessionSlot } from "../../teleproto/network/dc/SessionSlot";
import { WebSocketTransport } from "../../teleproto/network";
import { ResourceManager } from "../../teleproto/client/files/ResourceManager";
import { ResourceState } from "../../teleproto/client/files/ResourceState";
import { MemorySession } from "../../teleproto/sessions";

afterEach(() => void vi.useRealTimers());

type Answer = (state: RequestState, slot: SessionSlot) => void;

function transferring(answer: Answer, connect?: () => Promise<unknown>) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const sent: RequestState[] = [];
    vi.spyOn(client._network, "getSession").mockImplementation(() => {
        const slot: SessionSlot = new SessionSlot({
            dcId: 2,
            idleTimeoutMs: 0,
            connect: async () => {
                await connect?.();
                return {
                    userDisconnected: false,
                    isConnected: () => true,
                    disconnect: async () => {},
                    addStateToQueue: (state: RequestState) => (sent.push(state), answer(state, slot)),
                    cancelRequest: (state: RequestState, reason: unknown) => state.reject(reason),
                } as never;
            },
        });
        return slot;
    });
    const run = (signal?: AbortSignal) => client._files.run("download", 2, () => new Api.help.GetConfig(), signal);
    return { client, run, sent };
}

const refuse = (errorCode: number, errorMessage: string): Answer => (state) =>
    state.reject(RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.help.GetConfig()));

test("a part cancelled before its connection is up is never asked for", async () => {
    let connected!: () => void;
    const { run, sent } = transferring(() => {}, () => new Promise<void>((resolve) => (connected = resolve)));
    const controller = new AbortController();
    const part = expect(run(controller.signal)).rejects.toThrow(MediaAbortError);
    await vi.waitFor(() => expect(connected).toBeDefined());
    controller.abort();
    await part;
    connected();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect([sent.length, getEventListeners(controller.signal, "abort").length]).toEqual([0, 0]);
});

test("a part whose connection dies while it is sent is repeated", async () => {
    const { run, sent } = transferring((state, slot) => {
        if (sent.length === 1) void slot.markDead("auth-broken");
        else state.resolve("done");
    });
    expect(await run(new AbortController().signal)).toBe("done");
    expect(sent).toHaveLength(2);
});

test("a pause between two attempts ends with the client", async () => {
    vi.useFakeTimers();
    const { client, run, sent } = transferring(refuse(420, "FLOOD_WAIT_25"));
    const part = expect(run()).rejects.toThrow("Network is closed");
    await vi.advanceTimersByTimeAsync(100);
    vi.mocked(client._network.getSession).mockRestore();
    await client.destroy();
    await vi.advanceTimersByTimeAsync(1000);
    await part;
    expect([sent.length, vi.getTimerCount()]).toEqual([1, 0]);
});

test("a refused request for the settings is not repeated", async () => {
    const bot = transferring(() => {}).client;
    const refused = vi.spyOn(bot, "invoke").mockRejectedValue(Object.assign(new Error("BOT_METHOD_INVALID"), { code: 400 }));
    for (let i = 0; i < 3; i++) {
        await bot._files.acquireDownload(2, 1);
        await bot._getAppConfig();
    }
    expect(refused).toHaveBeenCalledTimes(1);
});

test("the limits of transfers follow the account", () => {
    const { client } = transferring(() => {});
    const MB = 1024 * 1024;
    const limits = () => [client._files.manager("download", 2).maxLimit / MB, client._files.sessionCount("download", 2)];
    expect(limits()).toEqual([2, 2]);
    client._premium = true;
    expect(limits()).toEqual([16, 8]);
});

test("a transfer larger than the whole window goes on one request at a time", async () => {
    const manager = new ResourceManager(64, "baseline");
    const consumers = [1, 2].map(() => ({ resource: new ResourceState(512), onResources: () => {} }));
    for (const consumer of consumers) {
        consumer.resource.updateEstimatedLimit(1024);
        manager.register(consumer, 1);
    }
    await undefined;
    await undefined;
    expect(consumers.map(({ resource }) => resource.unused)).toEqual([0, 512]);
});

test("content servers are not used over WebSocket unless it is asked for", () => {
    const enabled = (params: object) => new TelegramClient(new MemorySession(), 1, "hash", params)._files.cdnEnabled;
    const transport = new WebSocketTransport();
    expect([enabled({}), enabled({ transport }), enabled({ transport, downloadPool: { cdnSupported: true } })]).toEqual([true, false, true]);
});

test("a part refused for want of a login is tried on five more connections", async () => {
    for (const [code, name, count] of [[401, "SESSION_EXPIRED", 6], [401, "AUTH_KEY_UNREGISTERED", 6], [401, "ACTIVE_USER_REQUIRED", 1], [400, "LOCATION_INVALID", 1]] as const) {
        const { run, sent } = transferring(refuse(code, name));
        await expect(run()).rejects.toMatchObject({ errorMessage: name });
        expect(sent).toHaveLength(count);
    }
});
