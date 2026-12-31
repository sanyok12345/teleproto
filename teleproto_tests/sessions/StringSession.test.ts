import { expect, test } from "vitest";
import { StringSession } from "../../teleproto/sessions";
import { AuthKey } from "../../teleproto/crypto/AuthKey";

async function authKey(seed: number) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, seed));
    return key;
}

test("the entity limit does not affect session strings or key restoration", async () => {
    const session = new StringSession();
    expect(session.save()).toBe("");
    session.setDC(4, "dc4.test", 443);
    session.authKey = await authKey(5);
    const saved = session.save();
    const restored = new StringSession(saved, { maxEntities: 10 });
    await restored.load();
    expect(restored.save()).toBe(saved);
    expect(restored.authKey?.equals(session.authKey)).toBe(true);
    expect(restored.authKey?.keyId?.equals(session.authKey.keyId!)).toBe(true);
    expect([restored.dcId, restored.serverAddress, restored.port]).toEqual([4, "dc4.test", 443]);
    restored.setAuthKey(await authKey(2), 2);
    restored.setUpdateState({ pts: 1, qts: 2, date: 3, seq: 4, channels: {} });
    restored.setConnectionState({ clock: { server: 2, local: 1 } });
    expect([restored.getConnectionState(), restored.save()]).toEqual([{ clock: { server: 2, local: 1 } }, saved]);
    restored.delete();
    await restored.load();
    expect(restored.save()).toBe("");
    expect(restored.getAuthKey()).toBeUndefined();
    expect(restored.getAuthKey(2)).toBeUndefined();
    expect([restored.getUpdateState(), restored.getConnectionState()]).toEqual([undefined, undefined]);
});

test("loads a login text with a bare IPv4 address and an unmodified key", async () => {
    const key = Buffer.alloc(256, 255);
    const data = Buffer.concat([Buffer.from([2, 192, 0, 2, 1, 1, 187]), key]);
    const session = new StringSession("1" + data.toString("base64").replaceAll("/", "_"));
    await session.load();
    expect([session.dcId, session.serverAddress, session.port]).toEqual([2, "192.0.2.1", 443]);
    expect(session.authKey?.getKey()).toEqual(key);
});

test("rejects unknown session versions and truncated addresses", () => {
    expect(() => new StringSession("2abc")).toThrow();
    expect(() => new StringSession("1" + Buffer.from([1, 0, 4, 1]).toString("base64"))).toThrow();
});
