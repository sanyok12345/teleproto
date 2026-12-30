import { afterEach, beforeEach, expect, test } from "vitest";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { StoreSession } from "../../teleproto/sessions";

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "store-session-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

const person = (id: number, fields: object = {}) => new Api.User({ id: bigInt(id), accessHash: bigInt(id * 10), firstName: `Name${id}`, ...fields });
const open = (name = "bot") => new StoreSession(join(home, name));
const fileOf = (key: string, name = "bot") => join(home, name, encodeURIComponent(`${join(home, name)}:${key}`));
const idOf = (session: StoreSession, key: string) => {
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
    session.processEntities([person(1, { username: "Durov", phone: "79990000000" })]);
    const restored = open();
    await restored.load();
    expect([restored.dcId, restored.serverAddress, restored.port]).toEqual([2, "149.154.167.51", 443]);
    expect([restored.authKey?.getKey(), restored.getAuthKey(4)?.getKey()]).toEqual([main.getKey(), other.getKey()]);
    expect(restored.getUpdateState()).toEqual({ pts: 5, qts: 6, date: 7, seq: 8, channels: { 9: 10 } });
    for (const key of ["durov", "@Durov", "+79990000000", "Name1", "1"]) expect(idOf(restored, key)).toBe(1);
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

test("a name saved by another session of the same folder is found", () => {
    const [first, second] = [open(), open()];
    const user = (id: number, username: string) => new Api.User({ id: bigInt(id), accessHash: bigInt(id), username });
    first.processEntities([user(1, "one")]);
    expect(second.getEntityRowsByUsername("one")?.[0]).toBe("1");
    first.processEntities([user(2, "two")]);
    expect([second.getEntityRowsByUsername("two")?.[0], second.getEntityRowsByUsername("three")]).toEqual(["2", undefined]);
});

test("a restricted file stays restricted", () => {
    const session = open();
    session.setDC(2, "149.154.167.51", 443);
    chmodSync(fileOf("dcId"), 0o600);
    session.setDC(4, "149.154.167.91", 443);
    expect([statSync(fileOf("dcId")).mode & 0o777, readFileSync(fileOf("dcId"), "utf8")]).toEqual([0o600, "4"]);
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
