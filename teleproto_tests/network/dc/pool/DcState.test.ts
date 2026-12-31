import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { AuthKey } from "../../../../teleproto/crypto/AuthKey";
import { DcStateRegistry as DcenterRegistry } from "../../../../teleproto/network";
import { DcState, DcStateRegistry } from "../../../../teleproto/network/dc/pool/DcState";
import { knownKey } from "../../fakeServer";

const salt = { validSince: 1, validUntil: 2, salt: 5n };

async function otherKey() {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, 9));
    return key;
}

test("a login is imported once for all who wait for it, and again after a failure", async () => {
    const dc = new DcState(4);
    let imports = 0;
    const authorize = (error?: Error) => dc.authorize(async () => (imports++, error ? Promise.reject(error) : undefined));
    const failed = await Promise.allSettled([authorize(new Error("busy")), authorize()]);
    expect([failed.map(({ status }) => status), dc.authorized, imports]).toEqual([["rejected", "rejected"], false, 1]);
    await Promise.all([authorize(), authorize()]);
    await authorize();
    expect([dc.authorized, imports]).toEqual([true, 2]);
    dc.unauthorize();
    await authorize();
    expect(imports).toBe(3);
});

test("a data center with a stored key counts as signed in", () => {
    const stored = knownKey();
    const states = new DcStateRegistry((dcId) => (dcId === 4 ? stored : undefined));
    expect([states.get(4).authorized, states.get(4).authKey === stored, states.get(5).authorized]).toEqual([true, true, false]);
    expect([...states.values()].map(({ dcId }) => dcId)).toEqual([4, 5]);
    states.clear();
    expect([...states.values()]).toEqual([]);
});

test("a data center used before the session was loaded takes over the stored key, and another key makes its salts void", async () => {
    let stored: AuthKey | undefined;
    const states = new DcStateRegistry(() => stored);
    const dc = states.get(4);
    stored = knownKey();
    await states.restoreKeys();
    expect([dc.authKey.equals(knownKey()), dc.authorized]).toEqual([true, true]);
    dc.salts = [salt];
    dc.unauthorize();
    await states.restoreKeys();
    expect([dc.salts, dc.authorized]).toEqual([[salt], false]);
    stored = await otherKey();
    await states.restoreKeys();
    expect([dc.authKey.equals(stored), dc.salts, dc.authorized]).toEqual([true, [], true]);
    stored = new AuthKey();
    await states.restoreKeys();
    expect(dc.authKey.getKey()).toEqual(Buffer.alloc(256, 9));
});

test("whoever keeps the salts hears of new ones", () => {
    const onSalts = vi.fn();
    const dc = new DcStateRegistry(undefined, onSalts).get(2);
    dc.salts = [salt];
    expect(onSalts).toHaveBeenCalledExactlyOnceWith(dc);
});

test("the data centers of a client have the members of 1.237.1", () => {
    const dc = new DcenterRegistry().get(2);
    expect([dc.salt.toString(), dc.throttle.nextAttemptAt()]).toEqual(["0", 0]);
    dc.updateSalt(bigInt(7));
    dc.updateSalt(bigInt.zero);
    dc.updateSalt(undefined);
    expect([dc.salt.toString(), dc.salts.length]).toEqual(["7", 1]);
    dc.salt = bigInt(8);
    dc.throttle.attempt();
    expect([dc.salt.toString(), dc.limits.pause() > 0, dc.mediaThrottle.nextAttemptAt()]).toEqual(["8", true, 0]);
    dc.throttle.networkChanged();
    expect(dc.limits.pause()).toBe(0);
});
