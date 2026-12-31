import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { Logger, LogLevel } from "../../teleproto/extensions/Logger";
import { KeyValueSession } from "../../teleproto/sessions";
import { FakeServer, config, knownKey } from "../network/fakeServer";

const unhandled = vi.fn();
beforeEach(() => {
    vi.useFakeTimers();
    process.on("unhandledRejection", unhandled);
});
afterEach(() => {
    vi.useRealTimers();
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
});

class Database {
    readonly rows = new Map<string, string>();
    isDown = false;

    get = (key: string) => this.work(() => this.rows.get(key));
    set = (key: string, value: string) => this.work(() => void this.rows.set(key, value));
    clear = () => this.work(() => this.rows.clear());

    private async work<T>(act: () => T): Promise<T> {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (this.isDown) throw new Error("the database is down");
        return act();
    }
}

const ann = new Api.User({ id: bigInt(777), accessHash: bigInt(-9), username: "annlee", firstName: "Ann" });

function telegram(): FakeServer {
    const server = new FakeServer();
    server.answer = (request) => {
        if (request instanceof Api.help.GetConfig) return config([{ id: 2, ip: "10.0.0.2" }]);
        if (request instanceof Api.updates.GetState) return new Api.updates.State({ pts: 100, qts: 1, date: 1, seq: 0, unreadCount: 0 });
        if (request instanceof Api.updates.GetDifference) return new Api.updates.DifferenceEmpty({ date: 1, seq: 0 });
        if (request instanceof Api.contacts.ResolveUsername) return new Api.contacts.ResolvedPeer({ peer: new Api.PeerUser({ userId: ann.id }), chats: [], users: [ann] });
        return request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined;
    };
    return server;
}

function clientOn(server: FakeServer, session: KeyValueSession) {
    const logs: string[] = [];
    const baseLogger = new Logger(LogLevel.WARN);
    baseLogger.handler = ({ level, message }) => void logs.push(`${level}: ${message}`);
    const client = new TelegramClient(session, 1, "hash", { baseLogger, entityCache: false });
    vi.spyOn(client, "_createConnection").mockImplementation(({ ipAddress, port }) => server.connection(ipAddress, port));
    return { client, logs };
}

function newLogin(database: Database) {
    const session = new KeyValueSession(database);
    session.setDC(2, "10.0.0.2", 443);
    session.setAuthKey(knownKey());
    return session;
}

async function after<T>(task: Promise<T>, ms = 1000): Promise<T> {
    task.catch(() => {});
    await vi.advanceTimersByTimeAsync(ms);
    return task;
}

const resolve = () => new Api.contacts.ResolveUsername({ username: "annlee" });

test("a second client goes on where the first one has stopped", async () => {
    const [database, server] = [new Database(), telegram()];
    const first = clientOn(server, newLogin(database));
    await after(first.client.connect());
    const message = new Api.Message({ id: 1, peerId: new Api.PeerUser({ userId: ann.id }), date: 1, message: "hello" });
    const updates = [new Api.UpdateNewMessage({ message, pts: 101, ptsCount: 1 })];
    server.push(new Api.Updates({ updates, users: [ann], chats: [], date: 1, seq: 0 }).getBytes());
    await vi.advanceTimersByTimeAsync(10);
    await after(first.client.destroy());
    server.requests.length = 0;
    const second = clientOn(server, new KeyValueSession(database));
    await after(second.client.connect());
    expect(server.requests.find(({ name }) => name === "updates.GetDifference")?.request.pts).toBe(101);
    const peer = new Api.InputPeerUser({ userId: ann.id, accessHash: ann.accessHash! });
    for (const key of ["annlee", 777, "@AnnLee", "t.me/annlee"]) expect(await after(second.client.getInputEntity(key))).toEqual(peer);
    expect(server.requests.some(({ name }) => /^(contacts|users)\./.test(name))).toBe(false);
    expect([first.logs, second.logs]).toEqual([[], []]);
    await after(second.client.destroy());
});

test("connect() fails if a new login cannot be saved, and works again with the database", async () => {
    const database = new Database();
    const session = newLogin(database);
    const { client } = clientOn(telegram(), session);
    await after(session.load());
    database.isDown = true;
    await expect(after(client.connect())).rejects.toThrow("the database is down");
    database.isDown = false;
    expect([await after(client.connect()), database.rows.has("login")]).toEqual([true, true]);
    await after(client.destroy());
});

test("no request waits for a database that is down, and the log says that nothing is saved", async () => {
    const database = new Database();
    const { client, logs } = clientOn(telegram(), newLogin(database));
    await after(client.connect());
    database.isDown = true;
    for (let i = 0; i < 30; i++) expect((await after(client.invoke(resolve()), 5)).users).toHaveLength(1);
    for (let i = 0; i < 20; i++) await after(client.invoke(resolve()));
    expect(new Set(logs)).toEqual(new Set(["warn: session.processEntities failed: Error: the database is down"]));
    expect(logs.length).toBeLessThan(6);
    await after(client.disconnect());
    expect(logs.at(-1)).toBe("error: The last changes of the session are not saved: Error: the database is down");
    database.isDown = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(database.rows.has("username:annlee")).toBe(false);
    await after(client.destroy());
    expect(database.rows.has("username:annlee")).toBe(true);
});

test("nothing is left in the database after logging out", async () => {
    const database = new Database();
    const { client, logs } = clientOn(telegram(), newLogin(database));
    await after(client.connect());
    await after(client.invoke(resolve()));
    expect(database.rows.has("peer:777")).toBe(true);
    await after(client.logOut(), 5000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([[...database.rows], logs]).toEqual([[], []]);
    await after(client.destroy());
});
