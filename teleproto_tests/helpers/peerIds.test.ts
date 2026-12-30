import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, type TelegramClient } from "../../teleproto";
import { EntityCache } from "../../teleproto/entityCache";
import { _intoIdSet } from "../../teleproto/events/common";
import { MemorySession, StoreSession } from "../../teleproto/sessions";
import { _getEntityPair, getPeer, getPeerId, resolveId } from "../../teleproto/Utils";

const user = (id: string) => new Api.PeerUser({ userId: bigInt(id) });
const chat = (id: string) => new Api.PeerChat({ chatId: bigInt(id) });
const channel = (id: string) => new Api.PeerChannel({ channelId: bigInt(id) });

const MONOFORUM = "1002147483649";
const MARK = "-2002147483649";
const LEGACY_MARK = "-1001002147483649";

const marks: [string, Api.TypePeer, string][] = [
    ["1", user("1"), "1"],
    ["1099511627775", user("1099511627775"), "1099511627775"],
    ["1", chat("1"), "-1"],
    ["100512345", chat("100512345"), "-100512345"],
    ["1001234567", chat("1001234567"), "-1001234567"],
    ["100123456789", chat("100123456789"), "-100123456789"],
    ["999999999999", chat("999999999999"), "-999999999999"],
    ["1", channel("1"), "-1000000000001"],
    ["123456789", channel("123456789"), "-1000123456789"],
    ["1234567890", channel("1234567890"), "-1001234567890"],
    ["12345678901", channel("12345678901"), "-1012345678901"],
    ["997852516352", channel("997852516352"), "-1997852516352"],
    [MONOFORUM, channel(MONOFORUM), MARK],
    ["3000000000000", channel("3000000000000"), "-4000000000000"],
];

const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function storeSession() {
    const directory = mkdtempSync(join(tmpdir(), "teleproto-session-"));
    directories.push(directory);
    return new StoreSession(directory);
}

test.each(marks)("ID %s of %o is marked as %s and back", (id, peer, mark) => {
    expect(getPeerId(peer)).toBe(mark);
    expect(getPeerId(peer, false)).toBe(id);
    expect(getPeerId(mark)).toBe(mark);
    expect(getPeerId(mark, false)).toBe(id);
    const [resolved, kind] = resolveId(bigInt(mark));
    expect(resolved.toString()).toBe(id);
    expect(peer).toBeInstanceOf(kind);
    expect(getPeer(bigInt(mark)).getBytes()).toEqual(peer.getBytes());
});

test("marks of different peers never collide", () => {
    expect(new Set(marks.map(([, , mark]) => mark)).size).toBe(marks.length);
    expect(getPeerId(channel("123456789"))).not.toBe(getPeerId(chat("100123456789")));
});

test("an already marked channel ID inside a peer is unmarked first", () => {
    expect(getPeerId(channel("-1001234567890"))).toBe("-1001234567890");
    expect(getPeerId(channel(MARK))).toBe(MARK);
});

test("marks written by older releases still lead to the same channel", async () => {
    expect(getPeerId(LEGACY_MARK)).toBe(MARK);
    expect(getPeer(bigInt(LEGACY_MARK)).getBytes()).toEqual(channel(MONOFORUM).getBytes());
    await expect(_intoIdSet({} as TelegramClient, [LEGACY_MARK, bigInt("-1001234567890"), -7])).resolves.toEqual([
        MARK, "-1001234567890", "-7",
    ]);
});

test("caches and sessions find a channel by its mark, its older mark and its bare ID", () => {
    const entity = new Api.InputPeerChannel({ channelId: bigInt(MONOFORUM), accessHash: bigInt(15) });
    const cache = new EntityCache();
    const sessions = [new MemorySession(), storeSession()];
    cache.add([entity]);
    for (const session of sessions) session.processEntities([entity]);
    for (const key of [MARK, LEGACY_MARK, MONOFORUM]) {
        expect(cache.get(key).getBytes()).toEqual(entity.getBytes());
        for (const session of sessions) expect(session.getInputEntity(key).getBytes()).toEqual(entity.getBytes());
    }
    expect(cache.delete(LEGACY_MARK)).toBe(true);
    expect(cache.size).toBe(0);
});

test("a store session saved by an older release keeps its access hashes", () => {
    const session = storeSession();
    const { store, sessionName } = session as unknown as { store: { set(key: string, value: unknown): void }; sessionName: string };
    store.set(sessionName + LEGACY_MARK, [LEGACY_MARK, "15", "direct", null, "Direct"]);
    store.set(sessionName + "-1001234567890", ["-1001234567890", "16", "channel", null, "Channel"]);
    const direct = new Api.InputPeerChannel({ channelId: bigInt(MONOFORUM), accessHash: bigInt(15) }).getBytes();
    for (const key of [MARK, LEGACY_MARK, MONOFORUM, channel(MONOFORUM), "direct"]) {
        expect(session.getInputEntity(key).getBytes()).toEqual(direct);
    }
    const regular = new Api.InputPeerChannel({ channelId: bigInt("1234567890"), accessHash: bigInt(16) }).getBytes();
    for (const key of ["-1001234567890", "1234567890", channel("1234567890"), "channel"]) {
        expect(session.getInputEntity(key).getBytes()).toEqual(regular);
    }
    expect(() => session.getInputEntity("-1009999999999")).toThrow("Could not find input entity");
});

test("reads the peers known only from a message", () => {
    const origin = { peer: new Api.InputPeerEmpty(), msgId: 1 };
    expect(getPeerId(new Api.InputPeerUserFromMessage({ ...origin, userId: bigInt(5) }))).toBe("5");
    expect(getPeerId(new Api.InputPeerChannelFromMessage({ ...origin, channelId: bigInt(5) }))).toBe("-1000000000005");
});

test("a message of an unknown person never leads to a chat or a channel with the same number", () => {
    const cache = new EntityCache();
    cache.add([new Api.InputPeerChat({ chatId: bigInt(7) }), new Api.InputPeerChannel({ channelId: bigInt(7), accessHash: bigInt(15) })]);
    const peers = ["7", "-7", "-1000000000007"].map((mark) => _getEntityPair(mark, new Map(), cache)[1]?.className);
    expect(peers).toEqual([undefined, "InputPeerChat", "InputPeerChannel"]);
    const message = new Api.Message({ id: 1, peerId: user("7"), date: 1, message: "hi" });
    message._finishInit({ _entityCache: cache } as TelegramClient, new Map());
    expect([message.inputChat, message.inputSender]).toEqual([undefined, undefined]);
});
