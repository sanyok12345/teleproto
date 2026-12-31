import { expect, test } from "vitest";
import bigInt from "big-integer";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import type { EntityLike } from "../../teleproto/define";
import { EntityCache } from "../../teleproto/entityCache";
import { BaseSession, MemorySession, StringSession } from "../../teleproto/sessions";
import { Api } from "../../teleproto/tl";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { _getEntityPair, getInputPeer } from "../../teleproto/Utils";
import { channel, channelMark, chat, user } from "./people";

async function authKey(seed: number) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, seed));
    return key;
}

test("the base session is still known under its old name", () => {
    expect(MemorySession).toBe(BaseSession);
    expect(new StringSession()).toBeInstanceOf(MemorySession);
});

test("switching data centers preserves the current key for each DC", async () => {
    const session = new MemorySession();
    const first = await authKey(1);
    const second = await authKey(2);
    session.setDC(1, "dc1.test", 443);
    session.authKey = first;
    session.setAuthKey(second, 2);
    session.setDC(2, "dc2.test", 80);
    expect(session.authKey).toBe(second);
    expect(session.getAuthKey(1)).toBe(first);
    session.setDC(1, "dc1.test", 443);
    expect(session.authKey).toBe(first);
    expect(session.getAuthKey(2)).toBe(second);
    session.setAuthKey(undefined, 2);
    expect(session.getAuthKey(2)).toBeUndefined();
});

test("an object means exactly its own peer, a bare number any peer with that ID", () => {
    const session = new MemorySession();
    session.processEntities([chat(7)]);
    for (const key of [7, "7", 7n as never]) expect(session.getInputEntity(key)).toBeInstanceOf(Api.InputPeerChat);
    expect(session.getInputEntity(new Api.PeerChat({ chatId: bigInt(7) }))).toBeInstanceOf(Api.InputPeerChat);
    expect(() => session.getInputEntity(new Api.PeerUser({ userId: bigInt(7) }))).toThrow("Could not find input entity with key 7");
});

test("the hash of an invite link is not taken for a username", () => {
    const session = new MemorySession();
    session.processEntities([new Api.User({ id: bigInt(1), accessHash: bigInt(1), username: "abcdefgh" })]);
    expect(session.getInputEntity("https://t.me/abcdefgh")).toBeInstanceOf(Api.InputPeerUser);
    expect(() => session.getInputEntity("https://t.me/+abcdefgh")).toThrow("Could not find input entity");
});

test("what is no key at all leads to nobody", () => {
    const session = new MemorySession();
    session.processEntities([new Api.User({ id: bigInt(1), accessHash: bigInt(1), username: "undefined", firstName: "true" })]);
    for (const key of [undefined, true]) expect(() => session.getInputEntity(key as never)).toThrow(`Could not find input entity with key ${key}`);
});

test("unmarked IDs consistently prefer users, then chats, then channels", () => {
    const session = new MemorySession();
    session.processEntities([channel(7), chat(7), user(7)]);
    expect(session.getInputEntity(7)).toBeInstanceOf(Api.InputPeerUser);
    expect(session.getInputEntity("-7")).toBeInstanceOf(Api.InputPeerChat);
    expect(session.getInputEntity(channelMark(7))).toBeInstanceOf(Api.InputPeerChannel);
    expect(session.getEntityRowsById("7", false)?.[0]).toBe("7");
});

test("absent access hashes decoded as null never replace a known hash", () => {
    const cache = new EntityCache();
    const session = new MemorySession();
    const partial = new Reader(new Api.User({ id: bigInt.one }).getBytes()).tgReadObject();
    for (const batch of [[user(1)], [partial], [new Api.User({ id: bigInt.one, accessHash: bigInt(55), min: true })]]) {
        cache.add(batch);
        session.processEntities(batch);
    }
    expect((cache.get(1) as Api.InputPeerUser).accessHash.eq(10)).toBe(true);
    expect((session.getInputEntity(1) as Api.InputPeerUser).accessHash.eq(10)).toBe(true);
});

test("people and channels known only in part are not remembered, and asking for their input peer says why", () => {
    const person = new Api.User({ id: bigInt(5), accessHash: bigInt(55), min: true });
    const group = new Api.Channel({ id: bigInt(6), accessHash: bigInt(66), min: true, title: "Group", photo: new Api.ChatPhotoEmpty(), date: 1 });
    const cache = new EntityCache();
    const session = new MemorySession();
    cache.add([person, group]);
    session.processEntities([person, group]);
    expect([cache.size, session.getEntityRowsById("5"), session.getEntityRowsById(channelMark(6))]).toEqual([0, undefined, undefined]);
    expect(_getEntityPair("5", new Map([["5", person]]), cache)).toEqual([person, undefined]);
    expect(_getEntityPair("5", new Map([["5", user(5)]]), cache)[1]).toBeInstanceOf(Api.InputPeerUser);
    expect(_getEntityPair("5", new Map(), cache)).toEqual([undefined, undefined]);
    expect(() => getInputPeer(person)).toThrow("User without accessHash or min cannot be input");
    expect(() => getInputPeer(group)).toThrow("Channel without accessHash or min info cannot be input");
    expect(() => getInputPeer(new Api.PeerUser({ userId: bigInt(5) }))).toThrow("Cannot cast PeerUser to any kind of InputPeer");
});

test("missing optional entities do not discard the rest of an update", () => {
    const session = new MemorySession();
    session.processEntities(null);
    session.processEntities({ user: null, chat: undefined, users: [null, user(1)] });
    expect(session.getInputEntity("@EXAMPLE1")).toBeInstanceOf(Api.InputPeerUser);
    expect(session.getInputEntity("+999001")).toBeInstanceOf(Api.InputPeerUser);
    expect(session.getInputEntity("Name1")).toBeInstanceOf(Api.InputPeerUser);
});

for (const makeSession of [
    () => new MemorySession({ maxEntities: 2 }),
    () => new StringSession("", { maxEntities: 2 }),
]) {
    const name = makeSession().constructor.name;
    test(`${name} bounds saved peers and refreshes replaced rows`, () => {
        const session = makeSession();
        session.processEntities([user(1), user(2), user(1, 99), channel(7)]);
        expect(session.getEntityRowsById("2")).toBeUndefined();
        expect(session.getEntityRowsByUsername("example2")).toBeUndefined();
        expect(session.getEntityRowsByPhone("999002")).toBeUndefined();
        expect(session.getEntityRowsByName("Name2")).toBeUndefined();
        expect((session.getInputEntity(1) as Api.InputPeerUser).accessHash.eq(99)).toBe(true);
        expect(session.getInputEntity(channelMark(7))).toBeInstanceOf(Api.InputPeerChannel);
        session.delete();
        expect(session.getEntityRowsById("1")).toBeUndefined();
    });
}

test("session storage remains unlimited by default and with an explicit zero", () => {
    for (const session of [new MemorySession(), new StringSession("", { maxEntities: 0 })]) {
        for (let i = 1; i <= 4100; i++) session.processEntities([user(i)]);
        expect(session.getEntityRowsById("1")?.[0]).toBe("1");
        expect(session.getEntityRowsById("4100")?.[0]).toBe("4100");
    }
});

test.each([-1, NaN, 1.5, Infinity])("rejects an invalid session limit %s", (maxEntities) => {
    expect(() => new MemorySession({ maxEntities })).toThrow(RangeError);
});

test("cache and session accept single peers and lists in one response", () => {
    const response = { user: user(1), chat: chat(2), channel: channel(3), users: [user(4)], chats: [chat(5)] };
    const cache = new EntityCache();
    const session = new MemorySession();
    cache.add(response);
    session.processEntities(response);
    for (const key of ["1", "-2", channelMark(3), "4", "-5"]) {
        expect(cache.get(key).getBytes()).toEqual(session.getInputEntity(key).getBytes());
    }
    expect(cache.size).toBe(5);
});

test("an empty name never leads to somebody without a name", () => {
    const session = new MemorySession();
    session.processEntities([new Api.User({ id: bigInt(666), accessHash: bigInt(1), deleted: true }), new Api.ChatForbidden({ id: bigInt(5), title: "" })]);
    expect(() => session.getInputEntity("")).toThrow("Could not find input entity");
});

test.each(["@durov", " @Durov", "t.me/durov", "https://t.me/durov", "https://telegram.me/durov/", "tg://resolve?domain=durov", "https://durov.t.me", "+79990000000", "123456", 123456])(
    "%s never leads to somebody who only calls himself so",
    (key) => {
        const session = new MemorySession();
        const known = (id: number, fields: object) => session.processEntities([new Api.User({ id: bigInt(id), accessHash: bigInt(1), ...fields })]);
        const found = (name: EntityLike) => (session.getInputEntity(name) as Api.InputPeerUser).userId.toJSNumber();
        known(66, { firstName: String(key) });
        expect(() => session.getInputEntity(key)).toThrow("Could not find input entity");
        known(123456, { firstName: "Pavel", username: "durov", phone: "79990000000" });
        expect(found(key)).toBe(123456);
        expect(found("Pavel")).toBe(123456);
    }
);
