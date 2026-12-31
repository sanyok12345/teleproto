import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import type { EntityLike } from "../../teleproto/define";
import { KeyValueSession, StringSession, type KeyValueStorage } from "../../teleproto/sessions";
import { Api } from "../../teleproto/tl";
import { channel, channelMark, chat, user } from "./people";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const state = (pts: number) => ({ pts, qts: 1, date: 1, seq: 1, channels: {} });
const salts = { clock: { server: 2, local: 1 }, dcs: { 2: { keyId: "3", salts: [[4, 5, "-6"]] as [number, number, string][] } } };

async function keyOf(seed: number) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, seed));
    return key;
}

async function signedIn(storage: KeyValueStorage, seed = 7) {
    const session = new KeyValueSession(storage);
    await session.load();
    session.setDC(2, "149.154.167.51", 443);
    session.setAuthKey(await keyOf(seed));
    return session;
}

async function opened(storage: KeyValueStorage) {
    const session = new KeyValueSession(storage);
    await session.load();
    return session;
}

async function idOf(session: KeyValueSession, key: EntityLike): Promise<number | undefined> {
    const peer: any = await session.getInputEntity(key).catch(() => undefined);
    return (peer?.userId ?? peer?.channelId ?? peer?.chatId)?.toJSNumber();
}

class Database implements KeyValueStorage {
    readonly rows = new Map<string, string>();
    readonly calls: string[] = [];
    delayMs = 0;
    isDown = false;
    refuses: (key: string) => boolean = () => false;

    async get(key: string) {
        await this.work("get", key);
        return this.rows.get(key) ?? null;
    }

    async set(key: string, value: string) {
        await this.work("set", key);
        this.rows.set(key, value);
    }

    async clear() {
        await this.work("clear", "");
        this.rows.clear();
    }

    private async work(name: string, key: string) {
        this.calls.push(`${name} ${key}`.trim());
        if (this.delayMs) await later(this.delayMs);
        if (this.isDown || this.refuses(key)) throw new Error("the database is down");
    }
}

test("a map keeps everything for the next start", async () => {
    const storage = new Map<string, string>();
    const session = await signedIn(storage);
    session.setAuthKey(await keyOf(4), 4);
    session.setUpdateState(state(5));
    session.setConnectionState(salts);
    session.processEntities([user(1), chat(2), channel(3)]);
    await session.ensureSaved();
    const restored = await opened(storage);
    expect([restored.dcId, restored.serverAddress, restored.port]).toEqual([2, "149.154.167.51", 443]);
    expect([restored.getAuthKey()?.getKey(), restored.getAuthKey(4)?.getKey()]).toEqual([Buffer.alloc(256, 7), Buffer.alloc(256, 4)]);
    expect([restored.getUpdateState(), restored.getConnectionState()]).toEqual([state(5), salts]);
    for (const key of [1, "1", "Example1", "@example1", "https://t.me/Example1", "+999001"]) expect(await idOf(restored, key)).toBe(1);
    expect([await idOf(restored, 2), await idOf(restored, channelMark(3)), await idOf(restored, 3)]).toEqual([2, 3, 3]);
    for (const key of ["Name1", "nobody", "+7", 5]) expect(await idOf(restored, key)).toBeUndefined();
});

test("the values are what a program expects in its database", async () => {
    const storage = new Map<string, string>();
    const session = await signedIn(storage);
    session.setAuthKey(await keyOf(4), 4);
    session.setUpdateState(state(5));
    session.processEntities([user(1)]);
    await session.ensureSaved();
    const login = new StringSession();
    login.setDC(2, "149.154.167.51", 443);
    login.setAuthKey(await keyOf(7));
    expect(Object.fromEntries(storage)).toEqual({
        login: login.save(),
        keys: JSON.stringify({ 4: Buffer.alloc(256, 4).toString("base64") }),
        updates: '{"pts":5,"qts":1,"date":1,"seq":1,"channels":{}}',
        "peer:1": '["1","10","example1","999001","Name1"]',
        "username:example1": "1",
        "phone:999001": "1",
    });
});

test("users and chats are found while they wait for a slow database, and do not stay in memory", async () => {
    const database = new Database();
    const session = await signedIn(database);
    session.processEntities([user(1), user(2)]);
    expect([await idOf(session, "example1"), await idOf(session, "+999002"), database.calls]).toEqual([1, 2, expect.not.arrayContaining(["set peer:1"])]);
    database.delayMs = 300;
    await vi.advanceTimersByTimeAsync(1100);
    const found = idOf(session, "example1");
    await vi.advanceTimersByTimeAsync(1000);
    expect([await found, database.rows.has("peer:1")]).toEqual([1, true]);
    database.delayMs = 0;
    database.rows.set("peer:1", '["1","77","example1",null,"Name1"]');
    expect((await session.getInputEntity(1)).accessHash.toString()).toBe("77");
});

test("a person is saved again only after a change", async () => {
    const database = new Database();
    const session = await signedIn(database);
    session.processEntities([user(1), user(2)]);
    await session.ensureSaved();
    const before = database.calls.length;
    session.processEntities([user(1), user(2, 99)]);
    session.processEntities([user(1), user(2, 99)]);
    await session.ensureSaved();
    expect(database.calls.slice(before)).toEqual(["set peer:2", "set username:example2", "set phone:999002"]);
});

test("what changes while it is being saved is saved again, one write after the other", async () => {
    const database = new Database();
    const session = await signedIn(database);
    await session.save();
    session.setUpdateState(state(1));
    database.delayMs = 300;
    const first = session.ensureSaved();
    await vi.advanceTimersByTimeAsync(100);
    session.setUpdateState(state(2));
    session.setDC(2, "149.154.167.51", 80);
    database.delayMs = 1;
    const second = session.ensureSaved();
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all([first, second]);
    const restored = await opened(new Map(database.rows));
    expect([restored.port, restored.getUpdateState()]).toEqual([80, state(2)]);
});

test("a username leads to the person who was seen with it last", async () => {
    const named = (id: number, username?: string) => Object.assign(user(id), { username });
    const session = await signedIn(new Map());
    const steps: [Api.User[], string, number | undefined][] = [
        [[named(1, "shop"), named(2, "other")], "shop", 1],
        [[named(1, "renamed")], "shop", undefined],
        [[named(2, "shop")], "shop", 2],
        [[named(2, "other")], "shop", undefined],
        [[named(3, "busy"), named(4, "busy")], "busy", 4],
    ];
    for (const [people, username, owner] of steps) {
        session.processEntities(people);
        const waiting = await idOf(session, username);
        await session.ensureSaved();
        expect([waiting, await idOf(session, username)]).toEqual([owner, owner]);
    }
});

test("the update state is never saved before the people it came with", async () => {
    const database = new Database();
    const session = await signedIn(database);
    database.delayMs = 40;
    for (let pts = 1; pts <= 200; pts++) {
        session.processEntities([user(pts)]);
        session.setUpdateState(state(pts));
        await vi.advanceTimersByTimeAsync(50);
        const saved = JSON.parse(database.rows.get("updates") ?? '{"pts":1}').pts;
        if (database.rows.has("updates")) expect(database.rows.has(`peer:${saved}`)).toBe(true);
    }
});

test("a slow database is written to less often", async () => {
    const [quick, slow] = [new Database(), new Database()];
    slow.delayMs = 500;
    const sessions = await Promise.all([quick, slow].map(async (database) => {
        const session = new KeyValueSession(database);
        session.setDC(2, "149.154.167.51", 443);
        session.setAuthKey(await keyOf(1));
        return session;
    }));
    for (let pts = 1; pts <= 600; pts++) {
        for (const session of sessions) session.setUpdateState(state(pts));
        await vi.advanceTimersByTimeAsync(100);
    }
    const writes = [quick, slow].map(({ calls }) => calls.filter((call) => call === "set updates").length);
    expect([writes[0] > 50, writes[0] <= 60, writes[1] > 3, writes[1] < 10]).toEqual([true, true, true, true]);
});

test("a database that fails sometimes loses nothing", async () => {
    let seed = 7;
    const database = new Database();
    const session = await signedIn(database);
    database.delayMs = 5;
    database.refuses = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 10 < 3;
    let failures = 0;
    for (let id = 1; id <= 300; id++) {
        try {
            session.processEntities([user(id)]);
        } catch {
            failures++;
        }
        session.setUpdateState(state(id));
        await vi.advanceTimersByTimeAsync(500);
    }
    expect(failures).toBeGreaterThan(3);
    database.refuses = () => false;
    await vi.advanceTimersByTimeAsync(120_000);
    const restored = await opened(new Map(database.rows));
    expect(restored.getUpdateState()).toEqual(state(300));
    for (let id = 1; id <= 300; id++) expect(await idOf(restored, `Example${id}`)).toBe(id);
});

test("a database that is down is asked less and less often, and each failure is reported once", async () => {
    const database = new Database();
    const session = await signedIn(database);
    await session.ensureSaved();
    database.isDown = true;
    const before = database.calls.length;
    const reports: number[] = [];
    for (let second = 0; second < 100; second++) {
        const report = () => session.processEntities([user(1)]);
        if (database.calls.length - before > 3 * reports.length) {
            expect(report).toThrow("the database is down");
            reports.push(second);
        }
        expect(report).not.toThrow();
        await vi.advanceTimersByTimeAsync(1000);
    }
    expect(reports).toEqual([1, 3, 7, 15, 31, 61, 91]);
    database.isDown = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(database.rows.has("peer:1")).toBe(true);
});

test("a value that the database never takes does not hold up the others", async () => {
    const database = new Database();
    const session = await signedIn(database);
    database.refuses = (key) => key === "peer:1";
    session.processEntities([user(1), user(2)]);
    session.setUpdateState(state(5));
    await expect(session.ensureSaved()).rejects.toThrow("the database is down");
    expect([database.rows.has("peer:2"), database.rows.get("updates")]).toEqual([true, JSON.stringify(state(5))]);
});

test("save() tells when the login is not saved, and only then", async () => {
    const database = new Database();
    const session = await signedIn(database);
    database.isDown = true;
    await expect(session.save()).rejects.toThrow("the database is down");
    database.isDown = false;
    await session.save();
    expect(database.rows.has("login")).toBe(true);
    database.isDown = true;
    session.setAuthKey(await keyOf(4), 4);
    await session.save();
    expect(database.calls.at(-1)).toBe("set login");
    await expect(session.ensureSaved()).rejects.toThrow("the database is down");
    database.isDown = false;
    await session.ensureSaved();
    session.setAuthKey(await keyOf(5), 5);
    await session.save();
    await vi.advanceTimersByTimeAsync(1000);
    expect([4, 5].map((dcId) => JSON.parse(database.rows.get("keys")!)[dcId]?.length)).toEqual([344, 344]);
});

test("save() does not wait for people that a slow database is still taking", async () => {
    const database = new Database();
    const session = await signedIn(database);
    await session.save();
    database.delayMs = 5000;
    session.processEntities([user(1)]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(database.calls.at(-1)).toBe("set phone:999001");
    await session.save();
    expect(database.rows.has("peer:1")).toBe(false);
});

test("a login that cannot be read is not taken for a new session", async () => {
    const database = new Database();
    await (await signedIn(database)).save();
    const login = database.rows.get("login")!;
    database.isDown = true;
    const session = new KeyValueSession(database);
    await expect(session.load()).rejects.toThrow("the database is down");
    database.isDown = false;
    await session.load();
    expect(session.authKey?.getKey()?.[0]).toBe(7);
    database.rows.set("login", login.slice(0, 255));
    await expect(opened(database)).rejects.toThrow("The saved login is damaged");
    database.rows.set("login", "garbage");
    await expect(opened(database)).rejects.toThrow("Not a valid string");
});

test("a login of somebody else is not overwritten, not even if the storage hides its errors", async () => {
    const rows = new Map<string, string>();
    let isDown = false;
    const storage = { get: async (key: string) => (isDown ? undefined : rows.get(key)), set: async (key: string, value: string) => !isDown && !!rows.set(key, value), clear: () => rows.clear() };
    await (await signedIn(storage, 7)).save();
    const before = new Map(rows);
    isDown = true;
    const late = await signedIn(storage, 8);
    await expect(late.save()).rejects.toThrow("The storage has not saved login");
    isDown = false;
    await expect(late.save()).rejects.toThrow("The storage holds another login");
    expect(rows).toEqual(before);
    const same = new KeyValueSession(storage);
    same.setDC(2, "149.154.167.50", 443);
    same.setAuthKey(await keyOf(7));
    await same.save();
    expect((await opened(storage)).serverAddress).toBe("149.154.167.50");
    await late.delete();
    late.setDC(2, "149.154.167.51", 443);
    late.setAuthKey(await keyOf(8));
    await late.save();
    expect((await opened(storage)).authKey?.getKey()?.[0]).toBe(8);
});

test("a login that was saved although the database said no is still the own one", async () => {
    const rows = new Map<string, string>();
    let isLost = false;
    const set = async (key: string, value: string) => {
        rows.set(key, value);
        if (isLost) throw new Error("the connection was lost");
    };
    const session = await signedIn({ get: (key) => rows.get(key), set, clear: () => rows.clear() });
    await session.save();
    isLost = true;
    session.setDC(2, "149.154.167.51", 80);
    session.setAuthKey(await keyOf(8));
    await expect(session.save()).rejects.toThrow("the connection was lost");
    isLost = false;
    session.setDC(2, "149.154.167.51", 443);
    session.setAuthKey(await keyOf(7));
    await session.save();
    const restored = await opened(rows);
    expect([restored.port, restored.authKey?.getKey()?.[0]]).toEqual([443, 7]);
});

test("a new login takes the place of the old one, also if that did not work at once", async () => {
    const database = new Database();
    const session = await signedIn(database, 7);
    await session.save();
    database.isDown = true;
    session.setAuthKey(await keyOf(8));
    await expect(session.save()).rejects.toThrow("the database is down");
    database.isDown = false;
    await session.save();
    expect((await opened(database)).authKey?.getKey()?.[0]).toBe(8);
});

test("a first login that was saved although the database said no does not stand in the way of the next one", async () => {
    const rows = new Map<string, string>();
    let isLost = true;
    const set = async (key: string, value: string) => {
        rows.set(key, value);
        if (isLost) throw new Error("the connection was lost");
    };
    const session = await signedIn({ get: (key) => rows.get(key), set, clear: () => rows.clear() }, 7);
    await expect(session.save()).rejects.toThrow("the connection was lost");
    isLost = false;
    session.setAuthKey(await keyOf(8));
    await session.save();
    expect((await opened(rows)).authKey?.getKey()?.[0]).toBe(8);
});

test("the saved login stays while the account moves to another data center", async () => {
    const storage = new Map<string, string>();
    const session = await signedIn(storage);
    await session.save();
    session.setDC(4, "149.154.167.91", 443);
    await session.save();
    expect((await opened(storage)).dcId).toBe(2);
    session.setAuthKey(await keyOf(4));
    await session.ensureSaved();
    const restored = await opened(storage);
    expect([restored.dcId, restored.authKey?.getKey()?.[0], restored.getAuthKey(2)?.getKey()?.[0]]).toEqual([4, 4, 7]);
});

test("nothing is left after logging out, and nothing of it comes back with the next login", async () => {
    const storage = new Map<string, string>();
    const session = await signedIn(storage);
    session.setAuthKey(await keyOf(4), 4);
    session.processEntities([user(1), user(2)]);
    await session.ensureSaved();
    session.processEntities([user(3)]);
    session.setUpdateState(state(5));
    await session.delete();
    session.setUpdateState(undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([...storage]).toEqual([]);
    session.setDC(2, "149.154.167.51", 443);
    for (const [seed, dcId] of [[7, 2], [4, 4]]) session.setAuthKey(await keyOf(seed), dcId);
    session.processEntities([user(1)]);
    await session.ensureSaved();
    expect([...storage.keys()].sort()).toEqual(["keys", "login", "peer:1", "phone:999001", "updates", "username:example1"]);
    expect(storage.get("updates")).toBe("null");
});

test("logging out waits for what is being saved", async () => {
    const database = new Database();
    const session = await signedIn(database);
    session.processEntities([user(1)]);
    database.delayMs = 200;
    const saving = session.ensureSaved();
    await vi.advanceTimersByTimeAsync(500);
    database.delayMs = 1;
    const leaving = session.delete();
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([saving, leaving]);
    expect([[...database.rows], database.calls.at(-1)]).toEqual([[], "clear"]);
    database.delayMs = 0;
    await (await signedIn(database, 9)).save();
    await session.load();
    expect(session.authKey?.getKey()?.[0]).toBe(9);
});

test("load() does not bring back what has changed since", async () => {
    const database = new Database();
    const session = await signedIn(database);
    await session.save();
    session.setDC(2, "149.154.167.51", 80);
    await session.load();
    expect(session.port).toBe(80);
});

test("nothing goes on after the last save, and a failure that is over is not reported", async () => {
    const database = new Database();
    const session = await signedIn(database);
    await session.save();
    database.isDown = true;
    session.processEntities([user(1)]);
    await expect(session.ensureSaved()).rejects.toThrow("the database is down");
    database.isDown = false;
    await session.ensureSaved();
    expect(vi.getTimerCount()).toBe(0);
    expect(() => session.processEntities([user(1)])).not.toThrow();
});

test.each<[string, (session: KeyValueSession) => void]>([
    ["users are being saved", () => {}],
    ["the login is being saved", (session) => (session.setDC(2, "149.154.167.51", 80), session.save().catch(() => {}))],
])("a last save that fails is really the last one, also while %s", async (_, act) => {
    const database = new Database();
    const session = await signedIn(database);
    await session.save();
    Object.assign(database, { isDown: true, delayMs: 50 });
    session.processEntities([user(1)]);
    await vi.advanceTimersByTimeAsync(990);
    act(session);
    await vi.advanceTimersByTimeAsync(20);
    const last = expect(session.ensureSaved()).rejects.toThrow("the database is down");
    await vi.advanceTimersByTimeAsync(1000);
    await last;
    const before = database.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect([database.calls.length, vi.getTimerCount()]).toEqual([before, 0]);
    session.setUpdateState(state(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(database.calls.length).toBeGreaterThan(before);
    database.isDown = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect([...database.rows.keys()].sort()).toEqual(["login", "peer:1", "phone:999001", "updates", "username:example1"]);
});

test("values that cannot be understood are left out, also if the storage has parsed them", async () => {
    const storage = new Map<string, any>();
    const session = await signedIn(storage);
    session.setAuthKey(await keyOf(4), 4);
    session.setUpdateState(state(5));
    session.processEntities([user(1), user(2)]);
    await session.ensureSaved();
    for (const [key, value] of storage) if (key !== "login") storage.set(key, JSON.parse(value));
    const parsed = await opened(storage);
    expect([parsed.getAuthKey(4)?.getKey()?.[0], parsed.getUpdateState(), await idOf(parsed, "example1")]).toEqual([4, state(5), 1]);
    storage.set("keys", '{"4":5,"5":"AAAA"}');
    const wrong = await opened(storage);
    expect([4, 5].map((dcId) => wrong.getAuthKey(dcId))).toEqual([undefined, undefined]);
    for (const key of ["keys", "updates", "connection", "peer:1"]) storage.set(key, "{damaged");
    const damaged = await opened(storage);
    expect([damaged.dcId, damaged.getAuthKey(4), damaged.getUpdateState(), await idOf(damaged, 1), await idOf(damaged, 2)]).toEqual([2, undefined, undefined, undefined, 2]);
});

test("people that wait for a dead database do not fill the memory", async () => {
    const database = new Database();
    const session = await signedIn(database);
    await session.save();
    database.isDown = true;
    for (let id = 1; id <= 20_000; id++) session.processEntities([user(id)]);
    expect([await idOf(session, 1), await idOf(session, 20_000).catch(() => undefined)]).toEqual([1, undefined]);
    database.isDown = false;
    await session.ensureSaved();
    session.processEntities([user(20_000)]);
    await session.ensureSaved();
    expect([await idOf(session, 1), await idOf(session, 20_000)]).toEqual([1, 20_000]);
}, 20_000);
