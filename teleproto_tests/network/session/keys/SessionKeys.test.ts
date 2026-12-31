import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { AuthKey } from "../../../../teleproto/crypto/AuthKey";
import { bareSalt } from "../../../../teleproto/network/mtproto/clock/SaltPool";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import type { DataCenter } from "../../../../teleproto/network/session/DataCenter";
import { SessionKeys } from "../../../../teleproto/network/session/keys/SessionKeys";
import type { SessionOptions } from "../../../../teleproto/network/session/SessionOptions";
import { SessionState } from "../../../../teleproto/network/session/SessionState";
import { sha1 } from "../../ige";

const NOW_S = 1_700_000_000;
const HOUR_S = 3600;

beforeEach(() => void vi.useFakeTimers({ now: NOW_S * 1000 }));
afterEach(() => void vi.useRealTimers());

const keyOf = (byte: number) => new AuthKey(Buffer.alloc(256, byte), sha1(Buffer.alloc(256, byte)));
const now = () => performance.now();

function keysOf(options: Partial<SessionOptions> = {}, authKey = keyOf(1)) {
    const clock = new ServerClock();
    clock.observe(NOW_S, now());
    const state = new SessionState(clock);
    const dc: DataCenter = { dcId: 2, authKey, authorized: true, salts: [] };
    const keys = new SessionKeys(dc, state, { isMainSender: true, ...options });
    const made = (byte: number, expiresAt?: number) => ({ authKey: Object.assign(keyOf(byte), { createdAt: NOW_S }), timeOffset: 0, serverSalt: bigInt(byte), expiresAt });
    return { keys, state, dc, made };
}

test("a session works with the permanent key, and makes one if there is none", async () => {
    expect(keysOf().keys.missing(now())).toBeUndefined();
    const { keys, state, dc, made } = keysOf({}, new AuthKey());
    const { authKey } = dc;
    expect(keys.missing(now())).toBe("permanent");
    await keys.adopt("permanent", { ...made(5), timeOffset: 100 }, now());
    expect([keys.missing(now()), keys.isOpen, dc.authKey === authKey, dc.authorized, dc.salts[0].salt]).toEqual([undefined, true, true, false, 5n]);
    expect([authKey.getKey(), authKey.createdAt, Math.round(state.clock.at(now()) - NOW_S)]).toEqual([keyOf(5).getKey(), NOW_S, 100]);
    expect(keys.activate().home).toBe(dc);
});

test("a key at work stays the same until another one takes its place", async () => {
    const { keys, state, made } = keysOf();
    const first = keys.activate();
    expect(keys.activate()).toBe(first);
    keys.refused();
    await keys.adopt("temporary", made(7, NOW_S + 24 * HOUR_S), now());
    expect([keys.activate().home === state.temporary, state.key === first]).toEqual([true, false]);
});

test("a key that takes the place of one that was removed from outside begins with its own salts", async () => {
    const { keys, dc, made } = keysOf();
    const first = keys.activate();
    await dc.authKey.setKey(undefined);
    expect(keys.missing(now())).toBe("permanent");
    await keys.adopt("permanent", made(5), now());
    expect([keys.activate() === first, keys.activate().salts.current(NOW_S)]).toEqual([false, 5n]);
});

test("a refused permanent key gets a temporary one, which has to be bound before the session is open", async () => {
    const { keys, made } = keysOf();
    expect([keys.refused(), keys.missing(now()), keys.isOpen]).toEqual(["kept", "temporary", false]);
    await keys.adopt("temporary", made(7, NOW_S + 24 * HOUR_S), now());
    expect([keys.missing(now()), keys.isOpen]).toEqual([undefined, false]);
    keys.bound(now());
    expect([keys.isOpen, keys.isAgeing(now())]).toEqual([true, false]);
});

test("a temporary key is renewed in its last hour and missing after its end", async () => {
    const { keys, made } = keysOf({ prefersTemporaryKeys: true });
    await keys.adopt("temporary", made(7, NOW_S + 2 * HOUR_S), now());
    const at = (seconds: number) => now() + seconds * 1000;
    expect([HOUR_S - 1, HOUR_S + 1].map((seconds) => keys.isAgeing(at(seconds)))).toEqual([false, true]);
    expect([2 * HOUR_S - 1, 2 * HOUR_S].map((seconds) => keys.missing(at(seconds)))).toEqual([undefined, "temporary"]);
    expect(keysOf().keys.isAgeing(at(1e9))).toBe(false);
});

test("a refused temporary key is replaced alone", async () => {
    const { keys, state, made } = keysOf({ prefersTemporaryKeys: true });
    await keys.adopt("temporary", made(7, NOW_S + 24 * HOUR_S), now());
    expect([keys.refused(), state.temporary, keys.missing(now())]).toEqual(["kept", undefined, "temporary"]);
    expect([keys.dropTemporary(), keysOf().keys.dropTemporary()]).toEqual([true, false]);
});

test("the binding decides about a refused permanent key", async () => {
    const { keys } = keysOf();
    keys.worked(now());
    keys.refused();
    expect(keys.bindingRefused(now())).toBe("suspended");
    keys.giveUpLogin();
    expect(keys.bindingRefused(now())).toBe("gone");
});

test("what comes under a temporary key says something about the permanent one only after the binding", async () => {
    const { keys, made } = keysOf();
    keys.refused();
    await keys.adopt("temporary", made(7, NOW_S + 24 * HOUR_S), now());
    keys.worked(now());
    expect(keys.bindingRefused(now())).toBe("gone");
    keys.bound(now());
    keys.giveUpLogin();
    keys.worked(now());
    expect(keys.bindingRefused(now())).toBe("suspended");
});

test("a login that has worked today under a temporary key is kept at a refused binding", async () => {
    const { keys, made } = keysOf({ prefersTemporaryKeys: true });
    await keys.adopt("temporary", made(7, NOW_S + 24 * HOUR_S), now());
    keys.bound(now());
    expect([keys.bindingRefused(now()), keys.needsProof]).toEqual(["suspended", false]);
});

test("where temporary keys are wanted from the start the permanent one has to prove itself first", async () => {
    const { keys } = keysOf({ prefersTemporaryKeys: true, isMainSender: false });
    expect([keys.bindingRefused(now()), keys.needsProof, keys.isOpen, keys.missing(now())]).toEqual(["kept", true, false, undefined]);
    keys.proven();
    expect([keys.needsProof, keys.missing(now())]).toEqual([false, "temporary"]);
    keys.bindingRefused(now());
    expect(keys.refused()).toBe("gone");
});

test.each(["content", "logout"] as const)("a key for %s is given up at the first refusal", (purpose) => {
    expect(keysOf({ purpose, isMainSender: false }).keys.refused()).toBe("gone");
});

test("a session that starts over goes back to the key it prefers", () => {
    const { keys } = keysOf();
    keys.worked(now());
    keys.refused();
    keys.startOver();
    expect([keys.isOpen, keys.bindingRefused(now())]).toEqual([true, "gone"]);
});

test("a forgotten key leaves nothing behind", async () => {
    const { keys, state, dc, made } = keysOf();
    dc.salts = [bareSalt(5n, NOW_S)];
    keys.refused();
    await keys.adopt("temporary", made(7, NOW_S + 24 * HOUR_S), now());
    keys.activate();
    await keys.forget();
    expect([dc.authKey.getKey(), dc.salts, dc.authorized, state.temporary, state.key, keys.missing(now())]).toEqual([undefined, [], false, undefined, undefined, "permanent"]);
});
