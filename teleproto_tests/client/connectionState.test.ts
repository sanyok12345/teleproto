import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { Logger } from "../../teleproto/extensions";
import { BaseSession, StoreSession } from "../../teleproto/sessions";
import { FakeServer, clientOf, config } from "../network/fakeServer";

const HOUR = 3600;
const HALF_HOUR = 1800;

let home: string;
beforeEach(() => {
    vi.useFakeTimers();
    home = mkdtempSync(join(tmpdir(), "connection-state-"));
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
});

const slot = () => Math.floor(Date.now() / 1000 / HALF_HOUR);
const saltAt = (index: number) => new Api.FutureSalt({ validSince: index * HALF_HOUR, validUntil: (index + 2) * HALF_HOUR, salt: bigInt(index) });

function telegram() {
    const server = new FakeServer();
    server.answer = (request) => {
        if (request instanceof Api.help.GetConfig) return config([{ id: 2, ip: "10.0.0.1" }]);
        if (request instanceof Api.updates.GetState) return new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 });
        if (request instanceof Api.updates.GetDifference) return new Api.updates.DifferenceEmpty({ date: 1, seq: 1 });
        return request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined;
    };
    server.offeredSalts = () => Array.from({ length: 64 }, (_, i) => saltAt(slot() + i));
    return server;
}

async function started(session: BaseSession): Promise<{ client: TelegramClient; server: FakeServer }> {
    const server = telegram();
    const client = clientOf(server, {}, session);
    client._log.setLevel("none" as never);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    return { client, server };
}

const savesOf = (session: BaseSession) => vi.spyOn(session, "setConnectionState");
const questions = ({ requests }: FakeServer) => requests.filter(({ name }) => name === "GetFutureSalts").length;

test("the next start uses the saved salts and asks for none", async () => {
    const { client } = await started(new StoreSession(join(home, "bot")));
    await client.destroy();
    vi.setSystemTime(Date.now() + 5 * HOUR * 1000);
    const session = new StoreSession(join(home, "bot"));
    const { client: second, server } = await started(session);
    expect(session.getConnectionState()?.dcs?.[2].salts).toHaveLength(64);
    expect([questions(server), server.requests[0].salt]).toEqual([0, BigInt(slot())]);
    await second.destroy();
});

test("a client that runs for three days saves only new salts", async () => {
    const session = new BaseSession();
    const save = savesOf(session);
    const { client, server } = await started(session);
    await vi.advanceTimersByTimeAsync(3 * 24 * HOUR * 1000);
    expect([save.mock.calls.length, questions(server)]).toEqual([3, 3]);
    await client.destroy();
    expect(save).toHaveBeenCalledTimes(3);
}, 20_000);

test("a start saves nothing if it learns nothing new, and the time if the clock of the computer has changed", async () => {
    const session = new BaseSession();
    await (await started(session)).client.destroy();
    const save = savesOf(session);
    vi.setSystemTime(Date.now() + 3 * HOUR * 1000);
    await (await started(session)).client.destroy();
    expect(save).not.toHaveBeenCalled();
    const { clock, dcs } = session.getConnectionState()!;
    session.setConnectionState({ clock: { server: clock!.server + HOUR, local: clock!.local }, dcs });
    const { client } = await started(session);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(session.getConnectionState()!.clock!.server - Date.now() / 1000).toBeLessThan(1);
    await client.destroy();
});

test("what was learned just before the end is saved, also if the program does not wait", async () => {
    const session = new BaseSession();
    const { client } = await started(session);
    client._serverClock.observe(Date.now() / 1000 + HOUR, performance.now());
    const save = savesOf(session);
    const stopping = client.destroy();
    expect(save).toHaveBeenCalledTimes(1);
    await stopping;
});

test("the salts of another key are not used", async () => {
    const session = new BaseSession();
    await (await started(session)).client.destroy();
    const state = session.getConnectionState()!;
    session.setConnectionState({ ...state, dcs: { 2: { ...state.dcs![2], keyId: "1" } } });
    const { client, server } = await started(session);
    expect([questions(server), server.requests[0].salt]).toEqual([1, expect.anything()]);
    await client.destroy();
});

test("a session that cannot save or read the state harms nobody", async () => {
    const refuse = (reason: string): never => {
        throw new Error(reason);
    };
    class Broken extends BaseSession {
        constructor(private readonly fail: () => never | Promise<never>) {
            super();
        }

        getConnectionState() {
            return refuse("no such table");
        }

        setConnectionState() {
            return this.fail();
        }
    }
    const warn = vi.spyOn(Logger.prototype, "warn");
    for (const session of [new Broken(() => refuse("read-only")), new Broken(async () => refuse("read-only"))]) {
        const { client } = await started(session);
        await vi.advanceTimersByTimeAsync(2000);
        const messages = new Set(warn.mock.calls.splice(0).map(([message]) => message));
        expect([...messages]).toEqual(["Failed to read the connection state: Error: no such table", "Failed to save the connection state: Error: read-only"]);
        await client.destroy();
    }
});

test("a session of an older program does not need to know about it", async () => {
    const session = Object.assign(new BaseSession(), { getConnectionState: undefined, setConnectionState: undefined });
    const warn = vi.spyOn(Logger.prototype, "warn");
    const { client } = await started(session as never);
    await vi.advanceTimersByTimeAsync(2000);
    await client.destroy();
    expect(warn).not.toHaveBeenCalled();
});

test("nothing is left of it after logging out", async () => {
    const session = new StoreSession(join(home, "bot"));
    const { client } = await started(session);
    await vi.advanceTimersByTimeAsync(2000);
    expect(session.getConnectionState()).toBeDefined();
    const leaving = client.logOut();
    await vi.advanceTimersByTimeAsync(5000);
    await leaving;
    expect([readdirSync(join(home, "bot")), session.getConnectionState()]).toEqual([[], undefined]);
});

test("nothing is saved for a key that is gone", async () => {
    const session = new BaseSession();
    const { client } = await started(session);
    const save = savesOf(session);
    client._serverClock.observe(Date.now() / 1000 + HOUR, performance.now());
    session.delete();
    await client.destroy();
    expect(save).not.toHaveBeenCalled();
});

test.each([
    ["was right", 0, 0, 0],
    ["is always an hour slow", HOUR, 0, 0],
    ["is always an hour fast", -HOUR, 0, 0],
    ["was set back meanwhile", 0, -HOUR, -600],
    ["was set forward meanwhile", 0, HOUR, HOUR],
])("ten minutes later the time of the servers is known again if the clock of the computer %s", (_, lead, moved, error) => {
    const now = Math.floor(Date.now() / 1000);
    const session = new BaseSession();
    session.setConnectionState({ clock: { server: now + lead, local: now } });
    vi.setSystemTime((now + 600 + moved) * 1000);
    const { _connectionState, _serverClock } = new TelegramClient(session, 1, "hash", {});
    _connectionState.restore();
    expect(_serverClock.at(performance.now())).toBeCloseTo(now + lead + 600 + error, 3);
    expect(_serverClock.isReliable).toBe(false);
});

test("a time the servers have told is not replaced by a saved one", () => {
    const session = new BaseSession();
    session.setConnectionState({ clock: { server: Date.now() / 1000 + HOUR, local: Date.now() / 1000 } });
    const { _connectionState, _serverClock } = new TelegramClient(session, 1, "hash", {});
    _serverClock.observe(Date.now() / 1000 + 7, performance.now());
    _connectionState.restore();
    expect(_serverClock.at(performance.now())).toBeCloseTo(Date.now() / 1000 + 7, 3);
});
