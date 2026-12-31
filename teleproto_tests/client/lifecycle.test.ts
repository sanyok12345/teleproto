import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { UpdateConnectionState, type MTProtoSender } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { NewMessage, Raw } from "../../teleproto/events";
import { Telegram, after, countNewKeys, ownUser, question, refusal } from "../network/dc/telegram";
import { knownKey } from "../network/fakeServer";

beforeEach(() => {
    vi.useFakeTimers();
    countNewKeys();
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function connected() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._log.setLevel("none" as never);
    client._sender = { userDisconnected: false, isConnected: () => true } as unknown as MTProtoSender;
    return { client };
}

class SlowSession extends MemorySession {
    readonly loaded: (() => void)[] = [];

    async load() {
        await new Promise<void>((resolve) => this.loaded.push(resolve));
        this.setAuthKey(knownKey(), 2);
    }
}

function slowlyStarting() {
    const telegram = new Telegram();
    const session = new SlowSession();
    const client = telegram.client({}, session);
    session.setAuthKey(undefined, 2);
    return { telegram, client, load: () => session.loaded.forEach((loaded) => loaded()) };
}

test("the own account is asked for once however many updates wait for it", async () => {
    const { client } = connected();
    let answer!: (users: Api.User[]) => void;
    const invoke = vi.spyOn(client, "invoke").mockImplementation(() => new Promise((resolve) => (answer = resolve as never)) as never);
    const seen: number[] = [];
    client.addEventHandler(({ message }: any) => void seen.push(message.id), new NewMessage({}));
    const peerId = new Api.PeerUser({ userId: bigInt(9) });
    for (let id = 1; id <= 50; id++) {
        const message = new Api.Message({ id, peerId, date: 1, message: "" });
        void client.updates.dispatch(new Api.UpdateNewMessage({ message, pts: id, ptsCount: 1 }));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
    answer([ownUser()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(50);
});

test("handlers of every kind get the first updates in order", async () => {
    for (const builder of [undefined, new Raw({}), new NewMessage({})]) {
        const { client } = connected();
        vi.spyOn(client, "invoke").mockResolvedValue([ownUser()] as never);
        const seen: number[] = [];
        client.addEventHandler(({ message }: any) => void seen.push(message.id), builder);
        for (let id = 1; id <= 5; id++) {
            const message = new Api.Message({ id, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "" });
            void client.updates.dispatch(new Api.UpdateNewMessage({ message, pts: id, ptsCount: 1 }));
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(seen).toEqual([1, 2, 3, 4, 5]);
    }
});

test("a lost question about the own account holds updates back for five seconds only", async () => {
    const { client } = connected();
    vi.spyOn(client, "invoke").mockReturnValue(new Promise(() => {}) as never);
    const seen = vi.fn();
    client.addEventHandler(seen, new Raw({}));
    void client.updates.dispatch(new Api.UpdateConfig());
    await vi.advanceTimersByTimeAsync(4999);
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toHaveBeenCalledTimes(1);
});

test("a program hears of the life of a client in the order of 1.237.1", async () => {
    const telegram = new Telegram();
    const client = telegram.client();
    const heard: string[] = [];
    for (const name of ["Connecting", "Connect", "Disconnect", "Reconnecting", "Reconnect", "Destroy"] as const) client[`on${name}`](() => void heard.push(name));
    client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
    client.addEventHandler((update: unknown) => void (update instanceof UpdateConnectionState && heard.push(`state ${update.state}`)));
    const hears = async (task: () => unknown) => {
        const result = await after(2000, Promise.resolve(task()));
        return [result, ...heard.splice(0)];
    };
    expect(await hears(() => client.connect())).toEqual([true, "Connecting", "Connect", "state 1"]);
    expect(await hears(() => client.connect())).toEqual([false]);
    expect(await hears(() => telegram.at("dc2").drop())).toEqual([undefined, "Disconnect", "state -1", "Reconnecting", "Connect", "state 1", "Reconnect"]);
    expect(await hears(() => client._switchDC(4))).toEqual([true, "Disconnect", "state -1", "Connecting", "Connect", "state 1"]);
    expect(await hears(() => client.disconnect())).toEqual([undefined, "Disconnect", "state -1"]);
    expect(await hears(() => client.disconnect())).toEqual([undefined]);
    expect(await hears(() => Promise.all([client.connect(), client.connect()]))).toEqual([[true, true], "Connecting", "Connect", "state 1"]);
    expect(await hears(() => client.destroy())).toEqual([undefined, "Disconnect", "Destroy"]);
    await expect(client.connect()).rejects.toThrow("Cannot connect a destroyed client");
    expect(() => client.onConnect(() => {})).toThrow("Cannot subscribe to a destroyed client");
});

test("connect() on a client that is reconnecting waits until it is back", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    telegram.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    telegram.at("dc2").drop();
    await vi.advanceTimersByTimeAsync(1000);
    const connecting = client.connect().then((isNew) => [isNew, client.connected]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await Promise.race([connecting, "waits"])).toBe("waits");
    telegram.accept = () => {};
    expect(await after(20_000, connecting)).toEqual([true, true]);
    await client.destroy();
});

test("connect() on a client that is reconnecting fails when the client gives up", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected({ reconnectRetries: 5 });
    telegram.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    telegram.at("dc2").drop();
    await vi.advanceTimersByTimeAsync(100);
    expect(client._sender!.lifecycle).toBe("reconnecting");
    await expect(after(60_000, client.connect())).rejects.toThrow("ECONNREFUSED");
    await client.destroy();
});

test("a client whose parts a program has replaced can be destroyed", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    Object.assign(client, { _connectedDeferred: { promise: Promise.resolve() }, _sender: undefined });
    expect(await client.destroy()).toBeUndefined();
});

test("a lifecycle handler that fails is reported and does not disturb the others", async () => {
    const client = new Telegram().client();
    const errors: string[] = [];
    client.onError = async ({ message }) => void errors.push(message);
    const connected = vi.fn();
    client.onConnect(async () => {
        throw new Error("careless");
    });
    client.onConnect(connected);
    const unsubscribed = vi.fn();
    client.onConnect(unsubscribed)();
    expect(() => client.onConnect("handler" as never)).toThrow("Lifecycle handler must be a function");
    expect(await after(100, client.connect())).toBe(true);
    expect([errors, connected.mock.calls.length, unsubscribed.mock.calls.length]).toEqual([["careless"], 1, 0]);
    await client.destroy();
});

test("a client stopped before its session is loaded does not connect", async () => {
    const { telegram, client, load } = slowlyStarting();
    const connecting = expect(client.connect()).rejects.toThrow("Connection attempt cancelled");
    await client.disconnect();
    load();
    await connecting;
    expect([telegram.dialed, client._sender, client.connected]).toEqual([[], undefined, undefined]);
    await client.destroy();
});

test("a client started again while its session is loading connects once", async () => {
    const { telegram, client, load } = slowlyStarting();
    const first = client.connect();
    await client.disconnect();
    const second = client.connect();
    load();
    expect(await after(100, Promise.all([first, second]))).toEqual([true, true]);
    expect(telegram.dialed).toEqual(["dc2"]);
    await client.destroy();
});

test("a start whose settings are refused is no start, and the next one asks again", async () => {
    let refusals = 1;
    const client = new Telegram((request) => (request instanceof Api.help.GetConfig && refusals-- > 0 ? refusal(400, "CONNECTION_API_ID_INVALID") : undefined)).client();
    await expect(after(100, client.connect())).rejects.toMatchObject({ errorMessage: "CONNECTION_API_ID_INVALID" });
    expect(client.updateManager.isRunning).toBe(false);
    expect([await after(100, client.connect()), await after(100, client.connect()), client.updateManager.isRunning]).toEqual([true, false, true]);
    await client.destroy();
});

test("a client that is connected again asks for nothing by itself and says so after the first answer", async () => {
    const telegram = new Telegram();
    const client = await telegram.connected();
    const returned = vi.fn();
    client.onReconnect(returned);
    const server = telegram.at("dc2");
    server.delayMs = 500;
    server.drop();
    await vi.advanceTimersByTimeAsync(1400);
    expect([client.connected, returned.mock.calls.length]).toEqual([true, 0]);
    await vi.advanceTimersByTimeAsync(5000);
    expect([telegram.asked, returned.mock.calls.length]).toEqual([[], 1]);
    await client.destroy();
});

test("a client that Telegram has forgotten meanwhile first asks for the updates it missed", async () => {
    let answer!: (difference: Api.updates.DifferenceEmpty) => void;
    const telegram = new Telegram((request) => (request instanceof Api.updates.GetDifference ? new Promise((resolve) => (answer = resolve)) : undefined));
    const client = await telegram.connected();
    const returned = vi.fn();
    client.onReconnect(returned);
    const server = telegram.at("dc2");
    server.delayMs = 100;
    server.drop();
    await vi.advanceTimersByTimeAsync(250);
    server.push(new Api.NewSessionCreated({ firstMsgId: server.nextId(), uniqueId: bigInt(5), serverSalt: bigInt(0) }).getBytes());
    await vi.advanceTimersByTimeAsync(2000);
    expect([telegram.asked, returned.mock.calls.length]).toEqual([["updates.GetDifference at dc2"], 0]);
    answer(new Api.updates.DifferenceEmpty({ date: 1, seq: 1 }));
    await vi.advanceTimersByTimeAsync(200);
    expect(returned).toHaveBeenCalledTimes(1);
    await client.destroy();
});

test("a stopped client leaves no timer and no connection behind, whatever it was doing", async () => {
    for (const stopAfterMs of [0, 1, 2, 3, 5, 10, 50, 1000]) {
        for (const stop of ["disconnect", "destroy"] as const) {
            const telegram = new Telegram();
            const client = telegram.client();
            client.addEventHandler(() => {}, new Raw({}));
            const connecting = client.connect().catch((error) => error.message);
            client.invoke(question(), 4).catch(() => {});
            await vi.advanceTimersByTimeAsync(stopAfterMs);
            await client[stop]();
            await vi.advanceTimersByTimeAsync(0);
            expect([await connecting, vi.getTimerCount()]).toEqual([expect.toBeOneOf([true, "Connection attempt cancelled", "Disconnected from dc 2"]), 0]);
            await client.destroy();
        }
    }
});

test("whoever waits for the first connection of a client learns of its end", async () => {
    const telegram = new Telegram();
    telegram.accept = () => new Promise(() => {});
    const client = telegram.client();
    const waiting = [client.connect(), client.invoke(question()), client.invoke(question(), 4)].map((task) => task.catch(({ message }) => message));
    await vi.advanceTimersByTimeAsync(1000);
    await after(0, client.destroy());
    expect(await Promise.all(waiting)).toEqual(["Connection attempt cancelled", expect.stringContaining("disconnected"), expect.stringContaining("disconnected")]);
    expect(vi.getTimerCount()).toBe(0);
});

test("the next attempt waits for the error handler, unless the program connects again", async () => {
    const telegram = new Telegram();
    telegram.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    const client = telegram.client();
    client.onError = () => new Promise((resolve) => setTimeout(resolve, 100_000));
    const attemptsIn = async (seconds: number) => {
        telegram.dialed.length = 0;
        await vi.advanceTimersByTimeAsync(seconds * 1000);
        return telegram.dialed.length;
    };
    const connecting = client.connect();
    expect([await attemptsIn(99), await attemptsIn(2), await attemptsIn(50)]).toEqual([1, 1, 0]);
    telegram.accept = () => {};
    expect([await after(10_000, client.connect()), await connecting, telegram.dialed.length]).toEqual([true, true, 1]);
    await client.destroy();
});

test("an error handler may use the client that is connecting", async () => {
    const telegram = new Telegram();
    let refusals = 1;
    telegram.accept = () => {
        if (refusals-- > 0) throw new Error("ECONNREFUSED");
    };
    const client = telegram.client();
    const answers: unknown[] = [];
    client.onError = async () => void answers.push(await client.invoke(question()));
    expect(await after(5000, client.connect())).toBe(true);
    expect(answers).toEqual([expect.any(Api.NearestDc)]);
    await client.destroy();
});
