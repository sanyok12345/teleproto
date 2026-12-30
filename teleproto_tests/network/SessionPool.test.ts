import { generateKeyPairSync } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { SessionSlot, downloadDcId, uploadDcId, type MTProtoSender } from "../../teleproto/network";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { _serverKeys } from "../../teleproto/crypto/RSA";
import { UnknownServerKeyError } from "../../teleproto/network/mtproto/authKeyExchange";
import { MemorySession } from "../../teleproto/sessions";
import { FakeServer, clientOf, config } from "./fakeServer";

afterEach(() => void vi.useRealTimers());

function dialing() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const senders: MTProtoSender[] = [];
    vi.spyOn(client, "_connectSender").mockImplementation((sender) => {
        senders.push(sender);
        return new Promise((_, reject) => {
            vi.spyOn(sender, "disconnect").mockImplementation(async () => reject(new Error("stopped")));
        });
    });
    return { client, senders };
}

test("a connection that is being made ends with the client", async () => {
    const { client, senders } = dialing();
    const connecting = expect(client._network.getSession(2).ensureConnected()).rejects.toThrow("sender slot removed");
    await vi.waitFor(() => expect(senders).toHaveLength(1));
    await client.destroy();
    await connecting;
    expect(senders[0].disconnect).toHaveBeenCalledTimes(1);
});

test("a connection whose turn comes after the end is not made", async () => {
    vi.useFakeTimers();
    const { client, senders } = dialing();
    const first = client._network.getSession(2).ensureConnected().catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await client._network.purge();
    await first;
    const second = client._network.getSession(2).ensureConnected().catch(() => "ended");
    await client._network.purge();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([await second, senders.length]).toEqual(["ended", 1]);
});

test("a sender stopped before its connection begins does not connect", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const sender = client._makeSender(4, () => {});
    const connect = vi.spyOn(sender, "connect");
    vi.spyOn(client, "getDC").mockImplementation(async () => {
        await sender.disconnect();
        return { id: 4, ipAddress: "127.0.0.1", port: 443 };
    });
    await expect(client._connectSender(sender, 4)).rejects.toThrow("Connection attempt cancelled");
    expect(connect).not.toHaveBeenCalled();
});

test("a session that cannot be saved does not stop the end of a connection", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    let onBreak!: (dcId: number, reason?: "auth-broken") => void;
    vi.spyOn(client, "_makeSender").mockImplementation((_dcId, callback) => {
        onBreak = callback as typeof onBreak;
        return { disconnect: async () => {}, isConnected: () => true } as unknown as MTProtoSender;
    });
    vi.spyOn(client, "_connectSender").mockImplementation(async (sender) => sender);
    const slot = client._network.getSession(4);
    await slot.ensureConnected();
    vi.spyOn(client.session, "setAuthKey").mockImplementation(() => {
        throw new Error("EROFS");
    });
    onBreak(4, "auth-broken");
    expect([slot.state, warn.mock.calls.length]).toEqual(["dead", 1]);
});

test("the check of a key ends with the client", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, 1));
    let closed = 0;
    const template = {
        clone: () => ({ connect: () => new Promise(() => {}), disconnect: async () => void closed++, toString: () => "silent" }),
    };
    const checking = client._validateAuthKey(2, key, template as never);
    await client.disconnect();
    expect(await checking).toBeUndefined();
    expect(closed).toBeGreaterThan(0);
});

test("every session at a data center has its own pauses and avoids a dead address", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    const client = clientOf(server);
    client._log.setLevel("none" as never);
    client._addresses.setOptions(config([{ id: 2, ip: "10.0.1.1", mediaOnly: true }, { id: 2, ip: "10.0.1.2", mediaOnly: true }]).dcOptions);
    server.accept = (address) => {
        if (address === "10.0.1.1:443") throw new Error("ECONNREFUSED");
    };
    const sessions = [0, 1, 2].map((index) => client._network.getSession(downloadDcId(2, index)).ensureConnected());
    await vi.advanceTimersByTimeAsync(0);
    expect(server.dialed).toEqual(["10.0.1.1:443", "10.0.1.1:443", "10.0.1.1:443"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.dialed.slice(3)).toEqual(["10.0.1.2:443", "10.0.1.2:443", "10.0.1.2:443"]);
    expect((await Promise.all(sessions)).every((session) => session.isConnected())).toBe(true);
    await client.destroy();
});

test("downloads with temporary keys use the media address as well", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    const client = clientOf(server, { pfs: true });
    client._log.setLevel("none" as never);
    client._addresses.setOptions(config([{ id: 2, ip: "10.0.0.2" }, { id: 2, ip: "10.0.1.2", mediaOnly: true }]).dcOptions);
    server.accept = () => new Promise(() => {});
    for (const dcId of [downloadDcId(2, 0), uploadDcId(2, 0)]) client._network.getSession(dcId).ensureConnected().catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(server.dialed).toEqual(["10.0.1.2:443", "10.0.0.2:443"]);
    await client.destroy();
});

test("a session that replaces one without a connection keeps its pauses until one connects", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    const client = clientOf(server, { connectionRetries: 1 });
    client._log.setLevel("none" as never);
    const startedAt = Date.now();
    const seconds = () => Math.floor((Date.now() - startedAt) / 1000);
    const dialedAt: number[] = [];
    server.accept = () => {
        dialedAt.push(seconds());
        if (seconds() < 60) throw new Error("ECONNREFUSED");
    };
    const connect = () => client._network.getSession(downloadDcId(2, 0)).ensureConnected().catch(() => undefined);
    const untilConnected = async () => {
        while (!(await connect()));
    };
    const connecting = untilConnected();
    await vi.advanceTimersByTimeAsync(70_000);
    await connecting;
    expect(dialedAt).toEqual([0, 1, 4, 8, 16, 32, 48, 64]);
    client._network.removeSession(downloadDcId(2, 0));
    const again = untilConnected();
    await vi.advanceTimersByTimeAsync(1000);
    await again;
    expect(dialedAt).toHaveLength(9);
    await client.destroy();
});

test("a client that was disconnected forgets the pauses of its sessions", async () => {
    vi.useFakeTimers();
    const server = new FakeServer();
    const client = clientOf(server, { connectionRetries: 1 });
    client._log.setLevel("none" as never);
    server.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    const dialsWithin = async (ms: number) => {
        const before = server.dialed.length;
        client._network.getSession(downloadDcId(2, 0)).ensureConnected().catch(() => {});
        await vi.advanceTimersByTimeAsync(ms);
        return server.dialed.length - before;
    };
    expect([await dialsWithin(1000), await dialsWithin(3000), await dialsWithin(500)]).toEqual([2, 1, 0]);
    await client.disconnect();
    expect(await dialsWithin(1000)).toBe(1);
    await client.destroy();
});

test("the authorization for another data center is imported again after an error", async () => {
    vi.useFakeTimers();
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client._log, "warn").mockImplementation(() => {});
    vi.spyOn(client, "invoke").mockResolvedValue(new Api.auth.ExportedAuthorization({ id: bigInt(1), bytes: Buffer.alloc(4) }) as never);
    const imported = vi.spyOn(client, "invokeWithSender").mockResolvedValue(undefined as never);
    const sender = client._makeSender(4, () => {});
    vi.spyOn(sender, "connect").mockResolvedValue(true);
    await client._connectSender(sender, 4);
    expect([imported.mock.calls[0][0].className, imported.mock.calls[0][1]]).toEqual(["auth.ImportAuthorization", sender]);
});

test("a content server gets no details about the client and no keys but its own", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", { deviceModel: "Laptop", systemVersion: "1.0", langPack: "tdesktop", langCode: "ru" });
    client._addresses.setOptions(config([{ id: 203, ip: "10.0.2.1", cdn: true }]).dcOptions);
    const header = (dcId?: number) => {
        const { deviceModel, systemVersion, langPack, langCode, params } = client._buildInitConnection(new Api.help.GetConfig(), dcId);
        return [deviceModel, systemVersion, langPack, langCode, params === undefined];
    };
    expect([header(), header(203)]).toEqual([["Laptop", "1.0", "tdesktop", "ru", false], ["n/a", "n/a", "", "", true]]);
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const key = new Api.CdnPublicKey({ dcId: 203, publicKey: publicKey.export({ type: "pkcs1", format: "pem" }) as string });
    vi.spyOn(client, "invoke").mockResolvedValue(new Api.CdnConfig({ publicKeys: [key] }) as never);
    const known = _serverKeys.size;
    await client._ensureCdnKeys();
    expect([_serverKeys.size, client._dcenters.get(203).cdnKeys?.size, client._dcenters.get(2).cdnKeys]).toEqual([known, 1, undefined]);
});

test("the keys of a content server are asked for again when it shows an unknown one", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._addresses.setOptions(config([{ id: 203, ip: "10.0.2.1", cdn: true }]).dcOptions);
    const invoke = vi.spyOn(client, "invoke").mockResolvedValue(new Api.CdnConfig({ publicKeys: [] }) as never);
    const make = vi.spyOn(client, "_makeSender");
    vi.spyOn(client, "_connectSender").mockImplementation(async (sender) => sender);
    await client._network.getSession(203).ensureConnected();
    const nextAddress = make.mock.calls[0][5]!;
    await client._ensureCdnKeys();
    nextAddress(new Error("dropped"));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(nextAddress(new UnknownServerKeyError("unknown key")).ipAddress).toBe("10.0.2.1");
    nextAddress(new UnknownServerKeyError("unknown key"));
    expect(invoke).toHaveBeenCalledTimes(2);
    await client.destroy();
});

test("idle connections close soon after the client was stopped", async () => {
    vi.useFakeTimers();
    let stopped = false;
    const session = { hasPendingWork: false, userDisconnected: false, disconnect: vi.fn(async () => {}) };
    const slot = new SessionSlot({ dcId: 2, idleTimeoutMs: 300_000, connect: async () => session as never, isClientStopped: () => stopped });
    await slot.ensureConnected();
    slot.enter();
    slot.leave();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.disconnect).not.toHaveBeenCalled();
    stopped = true;
    slot.enter();
    slot.leave();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.disconnect).toHaveBeenCalledTimes(1);
});

test("an idle session does not go on dialing during an outage", async () => {
    vi.useFakeTimers();
    const session = { hasPendingWork: false, isReconnecting: true, userDisconnected: false, disconnect: vi.fn(async () => {}) };
    const slot = new SessionSlot({ dcId: 2, idleTimeoutMs: 1000, connect: async () => session as never });
    await slot.ensureConnected();
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.disconnect).toHaveBeenCalledTimes(1);
});
