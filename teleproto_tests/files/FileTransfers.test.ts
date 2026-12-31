import { getEventListeners } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { Api, TelegramClient } from "../../teleproto";
import { transferKindFor } from "../../teleproto/client/files/FileTransfers";
import type { DownloadPoolOptions } from "../../teleproto/client/TelegramBaseClient";
import { MediaAbortError, RPCMessageToError } from "../../teleproto/errors";
import { Logger } from "../../teleproto/extensions";
import { SessionSlot, WebSocketTransport, type RequestState } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { FakeServer, clientOf, config, knownKey } from "../network/fakeServer";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

type Answer = (state: RequestState, slot: SessionSlot, id: number) => void;

function transferring(answer: Answer, connect?: () => Promise<unknown>, downloadPool: DownloadPoolOptions = {}) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", { baseLogger: new Logger("none" as never), downloadPool });
    const sent: RequestState[] = [];
    const slots = new Map<number, SessionSlot>();
    vi.spyOn(client._network, "getSession").mockImplementation((id) => {
        if (slots.has(id)) return slots.get(id)!;
        const session = {
            lifecycle: "connected",
            connect: async () => true,
            disconnect: async () => {},
            addStateToQueue: (state: RequestState) => (sent.push(state), answer(state, slot, id)),
            cancelRequest: (state: RequestState, reason: unknown) => ((state.cancelled = true), state.reject(reason)),
        };
        const slot: SessionSlot = new SessionSlot({ dcId: 2, session: session as never, route: undefined as never, prepare: async () => void (await connect?.()) });
        slots.set(id, slot);
        return slot;
    });
    const run = (signal?: AbortSignal, kind: "download" | "upload" = "download") => client._files.run(kind, 2, () => new Api.help.GetConfig(), signal);
    return { client, run, sent, slots };
}

const refusal = (errorCode: number, errorMessage: string) => RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.help.GetConfig());
const refuse = (errorCode: number, errorMessage: string): Answer => (state) => state.reject(refusal(errorCode, errorMessage));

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

async function partTimes(answer: Answer, client: object = {}) {
    vi.useFakeTimers({ now: 0 });
    const times: number[] = [];
    const transfer = transferring((...args) => {
        times.push(Date.now() / 1000);
        answer(...args);
    });
    Object.assign(transfer.client, client);
    const outcome = transfer.run().catch((error) => error.errorMessage);
    await vi.runAllTimersAsync();
    return [await outcome, times];
}

test("a part is sent again until its pauses pass a minute, or eight seconds for a bot", async () => {
    const lostLogin: Answer = (state) => state.reject(Object.assign(refusal(401, "SESSION_EXPIRED"), { isTemporary: true }));
    for (const [name, answer] of [["INTERNAL", refuse(500, "INTERNAL")], ["Timeout", refuse(-503, "Timeout")], ["BAD_GATEWAY", refuse(502, "BAD_GATEWAY")], ["SESSION_EXPIRED", lostLogin]] as const) {
        expect(await partTimes(answer)).toEqual([name, [0, 1, 3, 7, 15, 31]]);
        expect(await partTimes(answer, { _bot: true })).toEqual([name, [0, 1, 3, 7]]);
    }
    expect(await partTimes(refuse(420, "FLOOD_WAIT_25"))).toEqual(["FLOOD_WAIT_25", [0, 25, 50]]);
    expect(await partTimes(refuse(420, "FLOOD_WAIT_3"), { _bot: true })).toEqual(["FLOOD_WAIT_3", [0, 3, 6]]);
    expect(await partTimes(refuse(420, "FLOOD_WAIT_250"), { floodSleepThreshold: 300 })).toEqual(["FLOOD_WAIT_250", [0, 250]]);
    expect(await partTimes(refuse(420, "FLOOD_WAIT_60"), { floodSleepThreshold: 0 })).toEqual(["FLOOD_WAIT_60", [0, 60]]);
});

test("a final refusal ends a part at once", async () => {
    for (const [code, name] of [[400, "LOCATION_INVALID"], [401, "SESSION_EXPIRED"], [303, "FILE_MIGRATE_4"]] as const) expect(await partTimes(refuse(code, name))).toEqual([name, [0]]);
});

test("a session at home that does not know the login costs one of five repeats", async () => {
    expect(await partTimes(refuse(401, "AUTH_KEY_UNREGISTERED"))).toEqual(["AUTH_KEY_UNREGISTERED", [0, 0, 0, 0, 0, 0]]);
    let refusals = 2;
    const answer: Answer = (state, slot, id) => (refusals-- > 0 ? refuse(401, "AUTH_KEY_UNREGISTERED")(state, slot, id) : state.resolve("done"));
    expect(await partTimes(answer)).toEqual(["done", [0, 0, 0]]);
});

test("a wait for accounts without Premium does not end a part, however often", async () => {
    let refusals = 40;
    const answer: Answer = (state, slot, id) => (refusals-- ? refuse(420, "FLOOD_PREMIUM_WAIT_5")(state, slot, id) : state.resolve("done"));
    const [outcome, times] = await partTimes(answer, { _bot: true });
    expect([outcome, times.length, times.at(-1)]).toEqual(["done", 41, 200]);
});

test("the least busy session gets the next part, any of them when they are equal", async () => {
    const waiting: RequestState[] = [];
    const used: number[] = [];
    const { slots, run } = transferring((state, _slot, id) => (waiting.push(state), used.push(id)));
    const send = async (random: number) => {
        vi.spyOn(Math, "random").mockReturnValue(random);
        const sent = run(undefined, "upload");
        const count = waiting.length + 1;
        await vi.waitFor(() => expect(waiting).toHaveLength(count));
        return { answer: () => (waiting[count - 1].resolve(true), sent) };
    };
    for (const random of [0, 0.3, 0.6, 0.9]) await (await send(random)).answer();
    expect(used).toEqual([...slots.keys()]);
    const parts = [await send(0), await send(0), await send(0), await send(0)];
    expect([...slots.values()].map(({ load }) => load)).toEqual([1, 1, 1, 1]);
    await parts[2].answer();
    parts[2] = await send(0);
    expect(used.at(-1)).toBe(used.at(-3));
    await Promise.all(parts.map(({ answer }) => answer()));
});

test("a part that waits out a pause does not keep its session busy", async () => {
    vi.useFakeTimers();
    let isBusy = true;
    const { slots, run } = transferring((state, slot, id) => (isBusy ? refuse(420, "FLOOD_WAIT_30")(state, slot, id) : state.resolve(true)));
    const sent = run(undefined, "upload");
    await vi.advanceTimersByTimeAsync(1000);
    isBusy = false;
    expect([...slots.values()].map(({ load }) => load)).toEqual([0, 0, 0, 0]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await sent).toBe(true);
});

test("the first download does not wait for the settings, later ones follow them", async () => {
    const { client } = transferring(() => {});
    let answer!: (settings: Api.help.AppConfig) => void;
    vi.spyOn(client, "_ask").mockReturnValue(new Promise((resolve) => (answer = resolve as never)));
    client._bot = false;
    client._settings.askForAppConfig();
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

test("small files and those of unknown size have sessions of their own", () => {
    expect([undefined, 0, 20_479, 20_480].map(transferKindFor)).toEqual(["downloadSmall", "downloadSmall", "downloadSmall", "download"]);
});

test("the limits of a data center are settled when a known account first uses it", () => {
    const { client } = transferring(() => {});
    client.session.setDC(2, "127.0.0.1", 443);
    const counts = (dcId: number) => [client._files.sessionCount("download", dcId), client._files.sessionCount("upload", dcId)];
    const window = () => client._files.manager("download", 2).maxLimit / 1024 / 1024;
    expect([counts(2), counts(5), window()]).toEqual([[2, 4], [2, 8], 2]);
    client._premium = true;
    expect([counts(2), window()]).toEqual([[8, 8], 16]);
    client._premium = false;
    expect([counts(2), counts(4), window()]).toEqual([[8, 8], [2, 4], 16]);
    client._config = { tmpSessions: 2 } as Api.Config;
    expect([counts(4), counts(1)]).toEqual([[2, 4], [8, 8]]);
});

test("the home data center of a new client keeps the limits of an ordinary account", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetConfig ? config() : undefined);
    const client = clientOf(server, { baseLogger: new Logger("none" as never) });
    client._dcenters.get(2, knownKey());
    client.session.setAuthKey(undefined, 2);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    client._premium = true;
    expect([2, 4].map((dcId) => client._files.sessionCount("download", dcId))).toEqual([2, 8]);
    await client.destroy();
});

test("the numbers a program gives win over those of the account", () => {
    const { client } = transferring(() => {}, undefined, { sessions: 3, upload: { sessions: 20 }, inflightPerDc: 2, partSize: 64 * 1024 });
    client._premium = true;
    expect([client._files.sessionCount("download", 2), client._files.sessionCount("upload", 2)]).toEqual([3, 16]);
    expect(client._files.manager("download", 2).maxLimit).toBe(2 * 3 * 64 * 1024);
});

test("the settings are asked for when they do not name a content server", async () => {
    const { client } = transferring(() => {});
    const server = new Api.DcOption({ id: 203, ipAddress: "10.0.2.3", port: 443, cdn: true });
    const refresh = vi.spyOn(client._settings, "refresh").mockImplementation(async () => client._addresses.setOptions([server]));
    const isReachable = (dcId: number) => client._files.cdnReachable(dcId);
    expect([await isReachable(203), await isReachable(203), refresh.mock.calls.length]).toEqual([true, true, 1]);
    expect([await isReachable(204), refresh.mock.calls.length]).toEqual([false, 2]);
});

test("content servers are not used over WebSocket unless it is asked for", () => {
    const enabled = (params: object) => new TelegramClient(new MemorySession(), 1, "hash", params)._files.cdnEnabled;
    const transport = new WebSocketTransport();
    expect([enabled({}), enabled({ transport }), enabled({ transport, downloadPool: { cdnSupported: true } })]).toEqual([true, false, true]);
});
