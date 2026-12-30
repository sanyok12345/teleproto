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

test("an address that serves files no more is replaced by the current one", async () => {
    const used: SessionSlot[] = [];
    const { client, run } = transferring((state, slot) => {
        if (used.push(slot) === 1) refuse(400, "MTPROTO_CLUSTER_INVALID")(state, slot);
        else state.resolve("done");
    });
    const reload = vi.spyOn(client, "_reloadConfig").mockResolvedValue();
    expect(await run()).toBe("done");
    expect([reload.mock.calls.length, ...used.map(({ state }) => state)]).toEqual([1, "dead", "ready"]);
});

test("a data center that refuses every address ends the transfer", async () => {
    const { client, run, sent } = transferring(refuse(400, "MTPROTO_CLUSTER_INVALID"));
    vi.spyOn(client, "_reloadConfig").mockResolvedValue();
    await expect(run()).rejects.toMatchObject({ errorMessage: "MTPROTO_CLUSTER_INVALID" });
    expect(sent).toHaveLength(6);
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

test("a flood wait up to floodSleepThreshold does not end a transfer", async () => {
    vi.useFakeTimers();
    const outcome = async (isBot: boolean, floodSleepThreshold: number, seconds: number) => {
        const { client, run, sent } = transferring((state, slot) => (sent.length === 1 ? refuse(420, `FLOOD_WAIT_${seconds}`)(state, slot) : state.resolve("done")));
        Object.assign(client, { _bot: isBot, floodSleepThreshold });
        const part = run().catch((error) => error.constructor.name);
        await vi.advanceTimersByTimeAsync(seconds * 1000);
        return part;
    };
    expect([await outcome(true, 60, 60), await outcome(true, 60, 61), await outcome(true, 0, 9)]).toEqual(["done", "FloodWaitError", "FloodWaitError"]);
    expect([await outcome(false, 300, 300), await outcome(false, 60, 61), await outcome(false, 0, 60)]).toEqual(["done", "FloodWaitError", "done"]);
});

test("short flood waits end a part only when no other part arrives either", async () => {
    vi.useFakeTimers();
    const ends: string[] = [];
    for (const othersArrive of [true, false]) {
        let refusals = 5;
        const { client, run } = transferring((state, slot) => {
            if (state.request instanceof Api.help.GetNearestDc || !refusals--) state.resolve("complete");
            else refuse(420, "FLOOD_WAIT_3")(state, slot);
        });
        Object.assign(client, { _bot: true, floodSleepThreshold: 0 });
        void run().then(
            (answer) => ends.push(String(answer)),
            (error) => ends.push(error.errorMessage)
        );
        for (let second = 0; second < 20; second++) {
            await vi.advanceTimersByTimeAsync(1000);
            if (othersArrive) await client._files.run("download", 2, () => new Api.help.GetNearestDc());
        }
    }
    expect(ends).toEqual(["complete", "FLOOD_WAIT_3"]);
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

test("files sent one after another share a connection, parts of one file spread", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const slots = new Map<number, SessionSlot>();
    const connect = vi.fn(async () => ({
        userDisconnected: false,
        isConnected: () => true,
        addStateToQueue: (state: RequestState) => setTimeout(() => state.resolve(true), 1),
    }));
    vi.spyOn(client._network, "getSession").mockImplementation((id) => {
        if (!slots.has(id)) slots.set(id, new SessionSlot({ dcId: 2, idleTimeoutMs: 0, connect: connect as never }));
        return slots.get(id)!;
    });
    const part = () => client._files.run("upload", 2, () => new Api.help.GetConfig());
    for (let i = 0; i < 5; i++) await part();
    expect(connect).toHaveBeenCalledTimes(1);
    await Promise.all([part(), part(), part(), part()]);
    expect(connect).toHaveBeenCalledTimes(4);
});

test("the first download does not wait for the settings, later ones follow them", async () => {
    const { client } = transferring(() => {});
    let answer!: (settings: Api.help.AppConfig) => void;
    vi.spyOn(client, "invoke").mockReturnValue(new Promise((resolve) => (answer = resolve as never)));
    const start = () => {
        const started = client._files.acquireDownload(2, 1).then(() => "started");
        return Promise.race([started, new Promise((resolve) => setTimeout(resolve, 5, "waiting"))]);
    };
    expect(await start()).toBe("started");
    const value = new Api.JsonNumber({ value: 2 });
    const config = new Api.JsonObject({ value: [new Api.JsonObjectValue({ key: "small_queue_max_active_operations_count", value })] });
    answer(new Api.help.AppConfig({ hash: 1, config }));
    await client._getAppConfig();
    expect([await start(), await start()]).toEqual(["started", "waiting"]);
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

test("an older transfer keeps its share of the window when newer ones start", async () => {
    const manager = new ResourceManager(8, "baseline");
    const join = () => {
        const resource = new ResourceState(1);
        resource.updateEstimatedLimit(100);
        manager.register({ resource, onResources: () => {} }, 1);
        return resource;
    };
    const active: ResourceState[] = [];
    const shares: number[][] = [];
    for (let count = 0; count < 3; count++) {
        active.push(join());
        for (let round = 0; round < 8; round++) {
            await undefined;
            await undefined;
            for (const resource of active.filter(({ activeLimit }) => activeLimit > 0)) {
                resource.startUse(1);
                resource.stopUse(1);
            }
            manager.update();
        }
        await undefined;
        await undefined;
        shares.push(active.map(({ activeLimit }) => activeLimit));
    }
    expect(shares).toEqual([[8], [4, 4], [2, 3, 3]]);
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
