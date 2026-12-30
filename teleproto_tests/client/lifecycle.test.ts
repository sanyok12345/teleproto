import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MTProtoSender, MTProxyTransport } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { NewMessage, Raw } from "../../teleproto/events";
import { FakeServer, clientOf, config as serverConfig } from "../network/fakeServer";

const config = { date: 1000, expires: 4600, dcOptions: [] } as unknown as Api.Config;

function connected() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const sender = {
        userDisconnected: false,
        isConnected: () => !sender.userDisconnected,
        disconnect: async () => void (sender.userDisconnected = true),
    };
    client._sender = sender as unknown as MTProtoSender;
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    return { client, warn };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function online(answers: (() => unknown)[] = []) {
    let status = "disconnected";
    vi.spyOn(MTProtoSender.prototype, "isConnected").mockImplementation(() => status === "connected");
    vi.spyOn(MTProtoSender.prototype, "connect").mockImplementation(async () => Boolean((status = "connected")));
    vi.spyOn(MTProtoSender.prototype, "disconnect").mockImplementation(async () => void (status = "dead"));
    vi.spyOn(MTProtoSender.prototype, "send").mockImplementation(async () => (answers.shift() ?? (() => config))() as never);
}

class SlowSession extends MemorySession {
    loaded: (() => void)[] = [];

    load() {
        return new Promise<void>((resolve) => this.loaded.push(resolve));
    }
}

test("a disconnected client leaves no timer behind", async () => {
    const { client, warn } = connected();
    client._setConfig(config);
    expect(vi.getTimerCount()).toBe(1);
    await client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    client._setConfig(config);
    await client._reloadConfig();
    expect([vi.getTimerCount(), warn.mock.calls]).toEqual([0, []]);
});

test("a config request cut off by disconnect is not repeated", async () => {
    const { client, warn } = connected();
    vi.spyOn(client, "invoke").mockImplementation(async () => {
        await client.disconnect();
        throw new Error("Disconnected from dc 2");
    });
    await client._reloadConfig();
    expect([vi.getTimerCount(), warn.mock.calls]).toEqual([0, []]);
});

test("a failed config request is repeated while the client is connected", async () => {
    const { client } = connected();
    const invoke = vi.spyOn(client, "invoke").mockRejectedValueOnce(new Error("busy")).mockResolvedValue(config);
    await client._reloadConfig();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
});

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
    answer([new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(50);
});

test("handlers of every kind get the first updates in order", async () => {
    for (const builder of [undefined, new Raw({}), new NewMessage({})]) {
        const { client } = connected();
        vi.spyOn(client, "invoke").mockResolvedValue([new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true })] as never);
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

test("a client stopped before its session is loaded does not connect", async () => {
    online();
    const session = new SlowSession();
    const client = new TelegramClient(session, 1, "hash", {});
    const connecting = expect(client.connect()).rejects.toThrow("Connection attempt cancelled");
    await client.disconnect();
    session.loaded[0]();
    await connecting;
    expect([client._sender, client.connected]).toEqual([undefined, undefined]);
});

test("a client started again while its session is loading connects once", async () => {
    online();
    const session = new SlowSession();
    const client = new TelegramClient(session, 1, "hash", {});
    const first = client.connect();
    await client.disconnect();
    const second = client.connect();
    for (const loaded of session.loaded) loaded();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(MTProtoSender.prototype.connect).toHaveBeenCalledTimes(1);
    await client.destroy();
});

test("a failed first request does not leave the client half connected", async () => {
    const refusal = new Error("500: INTERNAL");
    online([
        () => {
            throw refusal;
        },
    ]);
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    await expect(client.connect()).rejects.toBe(refusal);
    expect(await client.connect()).toBe(true);
    await client._connectedDeferred.promise;
    expect(await client.connect()).toBe(false);
    await client.destroy();
});

test("reconnections share one request for the own account", async () => {
    const { client } = connected();
    vi.spyOn(client.updateManager, "catchUp").mockResolvedValue();
    let answer!: (users: Api.User[]) => void;
    const invoke = vi.spyOn(client, "invoke").mockImplementation(() => new Promise((resolve) => (answer = resolve as never)) as never);
    const handled = [client._handleReconnect(), client._handleReconnect(), client._handleReconnect()];
    expect(invoke).toHaveBeenCalledTimes(1);
    answer([new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true })]);
    await Promise.all(handled);
    void client._handleReconnect();
    expect(invoke).toHaveBeenCalledTimes(2);
    await client.destroy();
});

test("a reconnection whose question about the own account is lost still catches up", async () => {
    const { client } = connected();
    const catchUp = vi.spyOn(client.updateManager, "catchUp").mockResolvedValue();
    const invoke = vi.spyOn(client, "invoke").mockReturnValue(new Promise(() => {}) as never);
    const handled = [client._handleReconnect(), client._handleReconnect()];
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all(handled);
    expect([invoke.mock.calls.length, catchUp.mock.calls.length]).toEqual([1, 2]);
    await client.destroy();
});

test("an address is saved once a connection to it is up", async () => {
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetConfig ? serverConfig() : undefined);
    const working = new Set<string>();
    server.accept = (address) => {
        if (!working.has(address)) throw new Error("ECONNREFUSED");
    };
    const client = clientOf(server);
    client._log.setLevel("none" as never);
    const address = () => `${client.session.serverAddress}:${client.session.port}`;
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([address(), new Set(server.dialed)]).toEqual(["10.0.0.1:8443", new Set(["10.0.0.1:8443", "149.154.167.51:443"])]);
    working.add("149.154.167.51:443");
    await vi.advanceTimersByTimeAsync(40_000);
    await connecting;
    expect(address()).toBe("149.154.167.51:443");
    await client.destroy();
});

test("the session follows the client to another address, and only once that has answered", async () => {
    const server = new FakeServer();
    const self = new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true });
    const answers = (request: unknown) => {
        if (request instanceof Api.help.GetConfig) return serverConfig();
        return request instanceof Api.users.GetUsers ? { getBytes: () => Buffer.concat([Buffer.from("15c4b51c01000000", "hex"), self.getBytes()]) } : undefined;
    };
    server.answer = answers;
    const client = clientOf(server);
    client._log.setLevel("none" as never);
    const address = () => `${client.session.serverAddress}:${client.session.port}`;
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    expect(address()).toBe("10.0.0.1:8443");
    server.accept = (at) => {
        if (at === "10.0.0.1:8443") throw new Error("ECONNREFUSED");
    };
    server.answer = () => undefined;
    server.drop();
    await vi.advanceTimersByTimeAsync(5000);
    expect([client._sender!.address?.ipAddress, address()]).toEqual(["149.154.167.51", "10.0.0.1:8443"]);
    server.answer = answers;
    server.drop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(address()).toBe("149.154.167.51:443");
    await client.destroy();
});

test("a session that is stored only by save() gets the working address", async () => {
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetConfig ? serverConfig() : undefined);
    server.accept = (address) => {
        if (address === "10.0.0.1:8443") throw new Error("ECONNREFUSED");
    };
    const client = clientOf(server);
    client._log.setLevel("none" as never);
    const stored: string[] = [];
    vi.spyOn(client.session, "save").mockImplementation((async () => void stored.push(client.session.serverAddress)) as never);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(2000);
    await connecting;
    expect(stored.at(-1)).toBe("149.154.167.51");
    await client.destroy();
});

test("the address of a proxy is not saved as the address of the data center", async () => {
    online();
    const session = new MemorySession();
    session.setDC(2, "149.154.167.51", 443);
    const transport = new MTProxyTransport({ host: "proxy.example.org", port: 8888, secret: "00".repeat(16) });
    const client = new TelegramClient(session, 1, "hash", { transport });
    vi.spyOn(MTProtoSender.prototype, "address", "get").mockReturnValue({ id: 2, ipAddress: "proxy.example.org", port: 8888 });
    await client.connect();
    expect(`${session.serverAddress}:${session.port}`).toBe("149.154.167.51:443");
    await client.destroy();
});

test("an address that cannot be saved does not stop the connection", async () => {
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetConfig ? serverConfig() : undefined);
    server.accept = (address) => {
        if (address === "10.0.0.1:8443") throw new Error("ECONNREFUSED");
    };
    const client = clientOf(server);
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    vi.spyOn(client.session, "setDC").mockImplementation(() => {
        throw new Error("EROFS");
    });
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await connecting).toBe(true);
    expect(warn.mock.calls.flat().filter((text) => String(text).includes("EROFS"))).toHaveLength(1);
    await client.destroy();
});

test("a server too busy to send its configuration does not stop the start", async () => {
    const busy = Object.assign(new Error("INTERNAL"), { code: 500 });
    online([
        () => {
            throw busy;
        },
    ]);
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const invoke = vi.spyOn(client, "invoke").mockResolvedValue(config);
    expect(await client.connect()).toBe(true);
    invoke.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke.mock.calls.map(([request]) => request.className)).toContain("help.GetConfig");
    await client.destroy();
});

test("an error handler may use the client that is connecting", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._sender = { userDisconnected: false } as MTProtoSender;
    client.onError = async () => void (await client.getMe());
    await client._reportFailedConnection(new Error("refused"));
    let ended = false;
    client.onError = () => new Promise((resolve) => setTimeout(resolve, 20_000));
    const reported = client._reportFailedConnection(new Error("refused")).then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(19_999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await reported;
});
