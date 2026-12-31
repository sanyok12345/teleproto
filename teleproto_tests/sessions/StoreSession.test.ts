import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { MemorySession, StoreSession } from "../../teleproto/sessions";
import type { JsonStore } from "../../teleproto/sessions/storage/JsonStore";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "store-session-"))));
afterEach(() => {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
});

const person = (id: number, fields: object = {}) => new Api.User({ id: bigInt(id), accessHash: bigInt(id * 10), firstName: `Name${id}`, ...fields });
const open = (name = "bot") => new StoreSession(join(home, name));
const fileOf = (key: string, name = "bot") => join(home, name, encodeURIComponent(`${join(home, name)}:${key}`));
const idOf = (session: MemorySession, key: string) => {
    try {
        return (session.getInputEntity(key) as Api.InputPeerUser).userId.toJSNumber();
    } catch {
        return undefined;
    }
};

test("everything saved is there after a restart", async () => {
    const session = open();
    const [main, other] = [new AuthKey(), new AuthKey()];
    await main.setKey(Buffer.alloc(256, 1));
    await other.setKey(Buffer.alloc(256, 2));
    session.setDC(2, "149.154.167.51", 443);
    session.setAuthKey(main);
    session.setAuthKey(other, 4);
    session.setUpdateState({ pts: 5, qts: 6, date: 7, seq: 8, channels: { 9: 10 } });
    session.setConnectionState({ clock: { server: 2, local: 1 }, dcs: { 2: { keyId: "3", salts: [[4, 5, "-6"]] } } });
    session.processEntities([person(1, { username: "Durov", phone: "79990000000" })]);
    const restored = open();
    await restored.load();
    expect([restored.dcId, restored.serverAddress, restored.port]).toEqual([2, "149.154.167.51", 443]);
    expect([restored.authKey?.getKey(), restored.getAuthKey(4)?.getKey()]).toEqual([main.getKey(), other.getKey()]);
    expect(restored.getUpdateState()).toEqual({ pts: 5, qts: 6, date: 7, seq: 8, channels: { 9: 10 } });
    expect(restored.getConnectionState()).toEqual({ clock: { server: 2, local: 1 }, dcs: { 2: { keyId: "3", salts: [[4, 5, "-6"]] } } });
    for (const key of ["durov", "@Durov", "+79990000000", "Name1", "1"]) expect(idOf(restored, key)).toBe(1);
    expect(restored.getEntityRowsByUsername("DUROV")?.[0]).toBe("1");
    expect(idOf(restored, "nobody")).toBeUndefined();
});

test("files keep the names and the contents of earlier versions", () => {
    const name = "it's (new)*!";
    const session = open(name);
    session.processEntities([person(1, { username: "durov" })]);
    const [file] = readdirSync(join(home, name));
    expect(file.endsWith("it%27s%20%28new%29%2A%21%3A1")).toBe(true);
    expect(readFileSync(join(home, name, file), "utf8")).toBe('["1","10","durov",null,"Name1"]');
    writeFileSync(fileOf("2", name), '["2","20",null,null,"Old"]');
    expect(idOf(open(name), "Old")).toBe(2);
});

test("an unchanged person is not written again", () => {
    const session = open();
    session.processEntities([person(1), person(2)]);
    const files = ["1", "2"].map((id) => fileOf(id));
    const before = files.map((file) => statSync(file).ino);
    session.processEntities([person(1), person(2, { username: "changed" })]);
    const after = files.map((file) => statSync(file).ino);
    expect([after[0] === before[0], after[1] === before[1]]).toEqual([true, false]);
    expect(idOf(session, "changed")).toBe(2);
});

test("a session may grow past five megabytes", () => {
    const session = open();
    for (let id = 1; id <= 60; id++) session.processEntities([person(id, { lastName: "x".repeat(100_000) })]);
    session.setUpdateState({ pts: 1, qts: 1, date: 1, seq: 1, channels: Object.fromEntries(Array.from({ length: 1000 }, (_, id) => [id, id])) });
    expect(idOf(open(), "60")).toBe(60);
});

test("names follow the people who have them now", () => {
    const session = open();
    session.processEntities([person(1, { username: "first", firstName: "Ivan" }), person(2, { firstName: "Ivan" })]);
    expect([idOf(session, "first"), idOf(session, "Ivan")]).toEqual([1, 1]);
    session.processEntities([person(1, { username: "renamed", firstName: "Peter" })]);
    expect(idOf(session, "first")).toBeUndefined();
    session.processEntities([person(3, { username: "FIRST", firstName: "Ivan" })]);
    expect([idOf(session, "first"), idOf(session, "renamed"), idOf(session, "Peter")]).toEqual([3, 1, 1]);
    expect([2, 3]).toContain(idOf(session, "Ivan"));
});

test("a name leads to its first owner until the owner loses it", () => {
    const session = open();
    const names = { username: "shop", phone: "79990000000", firstName: "Shop" };
    session.processEntities([person(1001, names)]);
    expect(idOf(session, "shop")).toBe(1001);
    session.processEntities([person(1002, names)]);
    for (const key of ["shop", "+79990000000", "Shop"]) expect([idOf(session, key), idOf(open(), key)]).toEqual([1001, 1001]);
    session.processEntities([person(1001)]);
    for (const key of ["shop", "+79990000000", "Shop"]) expect([idOf(session, key), idOf(open(), key)]).toEqual([1002, 1002]);
});

test("an unchanged update state is not written again", () => {
    const session = open();
    const state = { pts: 5, qts: 6, date: 7, seq: 8, channels: { 9: 10 }, channelMessageIds: {} };
    session.setUpdateState(state);
    const file = fileOf("updateState");
    const before = statSync(file).ino;
    session.setUpdateState({ ...state, channels: { ...state.channels } });
    expect(statSync(file).ino).toBe(before);
    session.setUpdateState({ ...state, pts: 6 });
    expect(JSON.parse(readFileSync(file, "utf8")).pts).toBe(6);
    session.setUpdateState(undefined);
    expect(readdirSync(join(home, "bot"))).toEqual([]);
});

test("names are found whoever saved them", () => {
    const [session, other] = [open(), open()];
    session.processEntities([person(1, { username: "first" })]);
    expect(idOf(session, "first")).toBe(1);
    other.processEntities([person(1, { username: "second", phone: "79990000000", firstName: "Peter" }), person(2, { username: "third" })]);
    expect(["second", "+79990000000", "Peter", "third", "first"].map((name) => idOf(session, name))).toEqual([1, 1, 1, 2, undefined]);
    writeFileSync(fileOf("1"), JSON.stringify(["1", "10", "fourth", null, ""]));
    expect([idOf(session, "fourth"), idOf(session, "second")]).toEqual([1, undefined]);
});

test("an unknown name makes the session read only what has changed", () => {
    const session = open();
    const people = [person(1), person(2, { firstName: "Ivan" }), person(3, { firstName: "Ivan" })];
    session.processEntities(people);
    expect(idOf(session, "nobody")).toBeUndefined();
    const read = vi.spyOn((session as unknown as { store: JsonStore }).store, "get");
    session.processEntities(people);
    expect(idOf(session, "nobody")).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    session.processEntities([person(2, { username: "somebody" })]);
    expect(idOf(session, "somebody")).toBe(2);
});

test("a name goes to the next person who has it, also after other names were looked up", () => {
    const session = open();
    session.processEntities([person(1, { firstName: "Ivan" }), person(2, { firstName: "Ivan" })]);
    expect([idOf(session, "Ivan"), idOf(session, "nobody")]).toEqual([1, undefined]);
    session.processEntities([person(1, { firstName: "Peter" })]);
    expect([idOf(session, "Ivan"), idOf(session, "Peter")]).toEqual([2, 1]);
});

test("people that the session itself has saved are found at once, however long a search takes", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const session = open();
    const { store } = session as unknown as { store: JsonStore };
    const keys = store.keys.bind(store);
    vi.spyOn(store, "keys").mockImplementation((prefix) => {
        vi.advanceTimersByTime(1000);
        return keys(prefix);
    });
    expect(idOf(session, "shop")).toBeUndefined();
    session.processEntities([person(1, { username: "shop" })]);
    expect(idOf(session, "shop")).toBe(1);
});

test("a person is saved again after the session was deleted or the row was replaced", () => {
    const session = open();
    session.processEntities([person(1)]);
    session.delete();
    session.processEntities([person(1)]);
    expect(idOf(open(), "Name1")).toBe(1);
    session.processEntities([person(1, { username: "new" })]);
    session.processEntities([person(1)]);
    expect([idOf(open(), "new"), idOf(open(), "Name1")]).toEqual([undefined, 1]);
});

test("the last session that saves a person wins, also if it has saved the same before", () => {
    const [session, other] = [open(), open()];
    const first = [person(1, { username: "first" })];
    session.processEntities(first);
    other.processEntities([person(1, { username: "second" })]);
    session.processEntities(first);
    expect([idOf(other, "first"), idOf(other, "second")]).toEqual([1, undefined]);
    rmSync(fileOf("1"));
    session.processEntities(first);
    expect(idOf(open(), "first")).toBe(1);
});

test("a login that is saved already is not written again", async () => {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, 1));
    const signIn = (session: StoreSession) => {
        session.setDC(2, "149.154.167.51", 443);
        session.setAuthKey(key);
        session.testServers = false;
    };
    signIn(open());
    const files = () => readdirSync(join(home, "bot")).map((name) => statSync(join(home, "bot", name)).ino);
    const before = files();
    const session = open();
    await session.load();
    signIn(session);
    expect(files()).toEqual(before);
});

test("the key of the home data center is not saved among the others", async () => {
    const session = open();
    const [first, second] = [new AuthKey(), new AuthKey()];
    await first.setKey(Buffer.alloc(256, 1));
    await second.setKey(Buffer.alloc(256, 2));
    const others = () => Object.keys(JSON.parse(readFileSync(fileOf("dcAuthKeys"), "utf8")));
    session.setDC(2, "149.154.167.51", 443);
    session.setAuthKey(first);
    session.setAuthKey(second, 4);
    session.setDC(4, "149.154.167.91", 443);
    expect([session.authKey, others()]).toEqual([second, ["2"]]);
});

test("a store that only reads and writes is enough behind a session", () => {
    const session = open();
    const set = vi.fn();
    Object.assign(session, { store: { get: () => undefined, set } });
    session.processEntities([person(1)]);
    session.setUpdateState({ pts: 1, qts: 1, date: 1, seq: 1, channels: {} });
    session.setDC(2, "149.154.167.51", 443);
    expect(set).toHaveBeenCalledTimes(7);
    expect(session.getEntityRowsById("1")).toBeUndefined();
});

test("a map can take the place of the store", async () => {
    const values = new Map<string, unknown>();
    const store = {
        get: (key: string) => values.get(key),
        set: (key: string, value: unknown) => void values.set(key, value),
        remove: (key: string) => void values.delete(key),
        keys: (prefix: string) => [...values.keys()].filter((key) => key.startsWith(prefix)),
    };
    const openOnMap = async () => {
        const session = Object.assign(open(), { store, testServers: true });
        values.delete(join(home, "bot:testServers"));
        await session.load();
        return session;
    };
    const [main, other] = [new AuthKey(), new AuthKey()];
    await main.setKey(Buffer.alloc(256, 1));
    await other.setKey(Buffer.alloc(256, 2));
    const session = await openOnMap();
    session.setDC(2, "149.154.167.51", 443);
    session.setAuthKey(main);
    session.setAuthKey(other, 4);
    session.processEntities([person(1, { username: "durov" })]);
    const restored = await openOnMap();
    expect([restored.dcId, restored.testServers, restored.authKey?.getKey()?.[0], restored.getAuthKey(4)?.getKey()?.[0]]).toEqual([2, true, 1, 2]);
    expect([idOf(restored, "durov"), idOf(restored, "Name1"), idOf(restored, "nobody")]).toEqual([1, 1, undefined]);
    restored.delete();
    expect(values.size).toBe(0);
});

test("a restricted file stays restricted", () => {
    const session = open();
    session.setDC(2, "149.154.167.51", 443);
    chmodSync(fileOf("dcId"), 0o600);
    session.setDC(4, "149.154.167.91", 443);
    expect([statSync(fileOf("dcId")).mode & 0o777, readFileSync(fileOf("dcId"), "utf8")]).toEqual([0o600, "4"]);
});

test("a linked file is written where the link leads", () => {
    const session = open();
    session.setDC(2, "149.154.167.51", 443);
    const elsewhere = join(home, "elsewhere");
    renameSync(fileOf("dcId"), elsewhere);
    symlinkSync(elsewhere, fileOf("dcId"));
    session.setDC(4, "149.154.167.91", 443);
    expect([lstatSync(fileOf("dcId")).isSymbolicLink(), readFileSync(elsewhere, "utf8")]).toEqual([true, "4"]);
});

test("a failed write leaves nothing behind", () => {
    const session = open();
    session.setDC(2, "149.154.167.51", 443);
    const before = readdirSync(join(home, "bot"));
    rmSync(fileOf("dcId"));
    mkdirSync(join(fileOf("dcId"), "taken"), { recursive: true });
    expect(() => session.setDC(4, "149.154.167.91", 443)).toThrow();
    expect(readdirSync(join(home, "bot"))).toEqual(before);
});

test("deleting a session leaves the others in its folder", async () => {
    const session = open();
    session.setDC(2, "149.154.167.51", 443);
    session.processEntities([person(1, { username: "durov" })]);
    writeFileSync(join(home, "bot", "another%3AdcId"), "5");
    writeFileSync(join(home, "bot", "100%"), "not ours");
    expect(idOf(session, "durov")).toBe(1);
    session.delete();
    expect(readdirSync(join(home, "bot")).sort()).toEqual(["100%", "another%3AdcId"]);
    expect(idOf(session, "durov")).toBeUndefined();
    const restored = open();
    await restored.load();
    expect(restored.dcId).toBe(0);
});

test("an account with several usernames is found by the first active one, also after a restart", () => {
    const username = (name: string, active: boolean) => new Api.Username({ username: name, active });
    const usernames = [username("old", false), username("Shop", true), username("shop_vip", true)];
    const memory = new MemorySession();
    for (const session of [memory, open()]) session.processEntities([person(1, { usernames }), person(2, { username: "other" })]);
    for (const session of [memory, open()]) {
        expect(["shop", "@Shop", "other", "old"].map((key) => idOf(session, key))).toEqual([1, 1, 2, undefined]);
    }
});
