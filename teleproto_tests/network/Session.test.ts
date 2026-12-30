import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { Logger } from "../../teleproto/extensions";
import { MTProtoSender } from "../../teleproto/network";
import type { Connection } from "../../teleproto/network/connection";
import { AuthorizationLostError, type SessionOptions } from "../../teleproto/network/session/Session";
import { PlainSender } from "../../teleproto/network/mtproto/PlainSender";
import { InvalidBufferError, ProxyRejectedError, TypeNotFoundError } from "../../teleproto/errors";
import { FakeServer, container, knownKey, rpcResult } from "./fakeServer";

afterEach(() => void vi.useRealTimers());

async function microtasks(count: number) {
    for (let i = 0; i < count; i++) await undefined;
}

class SilentConnection {
    socket = {};
    usesRandomPadding = false;
    private fail?: (error: Error) => void;

    async connect() {}

    async send() {
        await microtasks(5);
    }

    recv() {
        return new Promise<Buffer>((_, reject) => (this.fail = reject));
    }

    async disconnect() {
        this.fail?.(new Error("closed"));
    }

    clone() {
        return new SilentConnection();
    }
}

const connection = () => new SilentConnection() as unknown as Connection;
const logger = new Logger("none" as never);

async function session(options: Partial<SessionOptions> = {}) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, 1));
    const client = { _buildInitConnection: (query: Api.AnyRequest) => query } as unknown as SessionOptions["client"];
    return new MTProtoSender(key, { logger, dcId: 2, client, isMainSender: false, ...options });
}

test("a request ends whenever the session is stopped", async () => {
    const outcomes = new Set<string>();
    for (let delay = 0; delay <= 60; delay++) {
        const sender = await session();
        await sender.connect(connection());
        const requests = Array.from({ length: 5 }, () => sender.send(new Api.help.GetNearestDc()));
        await microtasks(delay);
        await sender.disconnect();
        const ended = await Promise.race([Promise.allSettled(requests), new Promise((resolve) => setTimeout(resolve, 100, "never"))]);
        for (const { reason } of ended as PromiseRejectedResult[]) outcomes.add(reason.message);
    }
    expect([...outcomes]).toEqual(["Disconnected from dc 2"]);
});

test("a session stopped while it connects stays stopped", async () => {
    for (let delay = 0; delay <= 40; delay++) {
        const sender = await session();
        const connecting = sender.connect(connection()).catch(() => {});
        await microtasks(delay);
        await sender.disconnect();
        await connecting;
        await microtasks(20);
        expect(sender.lifecycle).toBe("dead");
    }
});

test("an error between two connections ends the session instead of the process", async () => {
    vi.useFakeTimers();
    const refused = { ...new SilentConnection(), connect: () => Promise.reject(new Error("refused")), disconnect: async () => {} };
    const nextConnection = () => {
        throw new Error("no address");
    };
    const sender = await session({ nextConnection });
    await expect(sender.connect(refused as unknown as Connection)).rejects.toThrow("no address");
    expect(sender.userDisconnected).toBe(true);
});

test("a server that does not answer a key request is given up", async () => {
    vi.useFakeTimers();
    const answer = expect(new PlainSender(connection(), logger).send(new Api.ReqPqMulti({ nonce: 1 as never }))).rejects.toThrow("ReqPqMulti got no answer within 10s");
    await vi.advanceTimersByTimeAsync(10_000);
    await answer;
    expect(vi.getTimerCount()).toBe(0);
});

async function online(server: FakeServer, options: Partial<SessionOptions> = {}, client: object = {}) {
    vi.useFakeTimers();
    const sender = new MTProtoSender(knownKey(), {
        logger,
        dcId: 2,
        client: { _buildInitConnection: (query: Api.AnyRequest) => query, updateManager: { catchUp() {} }, ...client } as never,
        isMainSender: false,
        ...options,
    });
    const connecting = sender.connect(server.connection());
    connecting.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    return { sender, connecting };
}

const dc = () => new Api.NearestDc({ country: "NL", thisDc: 2, nearestDc: 2 });
const question = () => new Api.help.GetNearestDc();

test("a slow server gets more time with every attempt", async () => {
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetNearestDc ? dc() : undefined);
    server.delayMs = 7000;
    const { sender } = await online(server);
    const answer = sender.send(question());
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await Promise.race([answer, "waiting"])).toBeInstanceOf(Api.NearestDc);
    expect(server.dialed).toHaveLength(3);
    await sender.disconnect();
});

test("a request without an answer for a minute gets a new connection on every session", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    sender.send(question()).catch(() => {});
    await vi.advanceTimersByTimeAsync(58_000);
    expect(server.dialed).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([server.dialed.length, server.names().includes("MsgsStateReq")]).toEqual([2, true]);
    await sender.disconnect();
});

test("a running session outlives a short refusal of the proxy", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    await vi.advanceTimersByTimeAsync(1000);
    server.accept = () => {
        throw new ProxyRejectedError("407");
    };
    server.drop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sender.userDisconnected).toBe(false);
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sender.isConnected()).toBe(true);
    server.accept = () => {
        throw new ProxyRejectedError("407");
    };
    server.drop();
    const before = server.dialed.length;
    const request = expect(sender.send(question())).rejects.toThrow("407");
    await vi.advanceTimersByTimeAsync(30_000);
    expect([sender.userDisconnected, server.dialed.length - before]).toEqual([true, 6]);
    await request;
});

test("only refusals of the proxy in a row end a running session", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    await vi.advanceTimersByTimeAsync(1000);
    let attempts = 0;
    server.accept = () => {
        throw ++attempts % 4 ? new ProxyRejectedError("407") : new Error("ECONNREFUSED");
    };
    server.drop();
    await vi.advanceTimersByTimeAsync(200_000);
    expect([sender.userDisconnected, attempts > 12]).toEqual([false, true]);
    await sender.disconnect();
});

test("a proxy that refuses the first connection ends the attempt at once", async () => {
    const server = new FakeServer();
    server.accept = () => {
        throw new ProxyRejectedError("407");
    };
    const { connecting } = await online(server);
    await expect(connecting).rejects.toThrow("407");
    expect(server.dialed).toHaveLength(1);
});

test("a request ends the long pause before the next attempt", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    await vi.advanceTimersByTimeAsync(11_000);
    server.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    server.drop();
    await vi.advanceTimersByTimeAsync(32_000);
    server.accept = () => {};
    const before = server.dialed.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.dialed).toHaveLength(before);
    sender.send(question()).catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(sender.isConnected()).toBe(true);
    await sender.disconnect();
});

test("a failed address is reported before the next one is asked for", async () => {
    const server = new FakeServer();
    server.accept = (address) => {
        if (address === "10.0.0.1:443") throw new Error("ECONNREFUSED");
    };
    const failed: string[] = [];
    const nextConnection = (connection: Connection, error: unknown) => {
        failed.push(`${connection.ip} ${(error as Error).message}`);
        return server.connection("10.0.0.2");
    };
    const { sender } = await online(server, { nextConnection });
    await vi.advanceTimersByTimeAsync(1000);
    expect([sender.isConnected(), failed]).toEqual([true, ["10.0.0.1 ECONNREFUSED"]]);
    await sender.disconnect();
});

const unknownKey = new InvalidBufferError(Buffer.from("6cfeffff", "hex"));

test("an update of an unknown type harms no other message, and the layer is named again", async () => {
    const server = new FakeServer();
    const catchUp = vi.fn();
    let asked = 0;
    server.answer = (request, msgId) => {
        if (!(request instanceof Api.help.GetNearestDc)) return undefined;
        if (++asked !== 2) return dc();
        const unknown = Buffer.from("78563412", "hex");
        server.push(container([{ msgId: server.nextId(), body: unknown }, { msgId: server.nextId(), body: rpcResult(msgId, dc().getBytes()) }]), server.nextId(), 0);
        return undefined;
    };
    const { sender } = await online(server, { isMainSender: true }, { updateManager: { catchUp } });
    const ask = async () => {
        const answer = sender.send(question());
        await vi.advanceTimersByTimeAsync(0);
        return Promise.race([answer, "waiting"]);
    };
    await ask();
    expect(catchUp).not.toHaveBeenCalled();
    expect(await ask()).toBeInstanceOf(Api.NearestDc);
    expect(catchUp).toHaveBeenCalledTimes(1);
    await ask();
    await ask();
    expect(server.requests.filter(({ name }) => name === "help.GetNearestDc").map(({ hasHeader }) => hasHeader)).toEqual([true, false, true, false]);
    await sender.disconnect();
});

test("after an answer of an unknown type the next request names the layer again", async () => {
    const server = new FakeServer();
    let layerIsKnown = true;
    server.answer = (request) => {
        if (!(request instanceof Api.help.GetNearestDc)) return undefined;
        layerIsKnown ||= server.requests[server.requests.length - 1].hasHeader;
        return layerIsKnown ? dc() : { getBytes: () => Buffer.from("78563412", "hex") };
    };
    const { sender } = await online(server);
    const ask = async () => {
        const answer = sender.send(question())!.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(0);
        return answer;
    };
    expect(await ask()).toBeInstanceOf(Api.NearestDc);
    layerIsKnown = false;
    expect(await ask()).toBeInstanceOf(TypeNotFoundError);
    expect(await ask()).toBeInstanceOf(Api.NearestDc);
    await sender.disconnect();
});

test("a question about lost requests is asked again after a wrong salt", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    const answer = sender.send(question());
    await vi.advanceTimersByTimeAsync(100);
    let questions = 0;
    server.answer = (request, msgId) => {
        if (request instanceof Api.help.GetNearestDc) return dc();
        if (!(request instanceof Api.MsgsStateReq) || ++questions > 1) return undefined;
        const salt = new Api.BadServerSalt({ badMsgId: msgId, badMsgSeqno: 0, errorCode: 48, newServerSalt: bigInt(7) });
        server.push(salt.getBytes(), server.nextId(), 0);
        return new Api.MsgsStateInfo({ reqMsgId: bigInt(1), info: Buffer.alloc(0) });
    };
    server.drop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await Promise.race([answer, "waiting"])).toBeInstanceOf(Api.NearestDc);
    expect(questions).toBe(2);
    await sender.disconnect();
});

test("a session whose login ended is given up with all its requests", async () => {
    const outcome = async (errorMessage: string) => {
        const server = new FakeServer();
        const refusal = new Api.RpcError({ errorCode: 401, errorMessage });
        server.answer = (request) => (request instanceof Api.help.GetNearestDc ? refusal : undefined);
        const { sender } = await online(server);
        const lost = [sender.send(question()), sender.send(question())].map((request) => request.catch((error) => error));
        await vi.advanceTimersByTimeAsync(10);
        const isAlive = !sender.userDisconnected;
        await sender.disconnect();
        return [isAlive, (await lost[0]).errorMessage, (await lost[1]) instanceof AuthorizationLostError];
    };
    expect(await outcome("AUTH_KEY_UNREGISTERED")).toEqual([false, "AUTH_KEY_UNREGISTERED", true]);
    expect(await outcome("SESSION_EXPIRED")).toEqual([false, "SESSION_EXPIRED", true]);
    expect(await outcome("ACTIVE_USER_REQUIRED")).toEqual([true, "ACTIVE_USER_REQUIRED", false]);
});

test("one refusal of the key does not repeat the requests on their way", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    const answer = sender.send(question());
    await vi.advanceTimersByTimeAsync(100);
    const [{ msgId }] = server.requests.filter(({ name }) => name === "help.GetNearestDc");
    server.answer = (request) => {
        if (!(request instanceof Api.MsgsStateReq)) return undefined;
        server.push(rpcResult(msgId, dc().getBytes()));
        return new Api.MsgsStateInfo({ reqMsgId: bigInt(1), info: Buffer.from([4]) });
    };
    server.drop(unknownKey);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await Promise.race([answer, "waiting"])).toBeInstanceOf(Api.NearestDc);
    expect(server.names().filter((name) => name === "help.GetNearestDc")).toHaveLength(1);
    await sender.disconnect();
});

test("a key that has just worked outlives a minute of refusals", async () => {
    const server = new FakeServer();
    const authKeyCallback = vi.fn();
    const client = { _validateAuthKey: vi.fn(async () => false) };
    server.answer = (request) => (request instanceof Api.help.GetNearestDc ? dc() : undefined);
    const { sender } = await online(server, { isMainSender: true, authKeyCallback }, client);
    await vi.advanceTimersByTimeAsync(2000);
    server.refusal = unknownKey;
    const answer = sender.send(question());
    await vi.advanceTimersByTimeAsync(50_000);
    expect(client._validateAuthKey.mock.calls.length).toBeGreaterThan(0);
    expect(authKeyCallback).not.toHaveBeenCalled();
    server.refusal = undefined;
    await vi.advanceTimersByTimeAsync(2000);
    expect(await Promise.race([answer, "waiting"])).toBeInstanceOf(Api.NearestDc);
    expect(sender.authKey.getKey()).toHaveLength(256);
    server.refusal = unknownKey;
    sender.send(question()).catch(() => {});
    await vi.advanceTimersByTimeAsync(59_000);
    expect(authKeyCallback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(authKeyCallback).toHaveBeenCalledWith(undefined, 2);
    await sender.disconnect();
});

test("a saved key that is refused from the start is given up after the check", async () => {
    const server = new FakeServer();
    const authKeyCallback = vi.fn();
    server.refusal = unknownKey;
    const { sender } = await online(server, { isMainSender: true, authKeyCallback }, { _validateAuthKey: async () => false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(authKeyCallback).toHaveBeenCalledWith(undefined, 2);
    await sender.disconnect();
});

test("a packet of another key costs the connection, not the key", async () => {
    const server = new FakeServer();
    const client = { _validateAuthKey: vi.fn(async () => false) };
    const { sender } = await online(server, { isMainSender: true }, client);
    server.refusal = Buffer.alloc(56, 1);
    sender.send(question()).catch(() => {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect(server.dialed.length).toBeGreaterThan(3);
    server.refusal = undefined;
    await vi.advanceTimersByTimeAsync(20_000);
    expect([client._validateAuthKey.mock.calls.length, sender.isConnected()]).toEqual([0, true]);
    await sender.disconnect();
});

const refuse = () => {
    throw new Error("ECONNREFUSED");
};

test("a clock set back does not lengthen the pause before a connection", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    server.accept = refuse;
    server.drop();
    await vi.advanceTimersByTimeAsync(10_000);
    server.accept = () => {};
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(17_000);
    expect(sender.isConnected()).toBe(true);
    await sender.disconnect();
});

test("every connect() has all its attempts", async () => {
    const server = new FakeServer();
    server.accept = refuse;
    const { sender, connecting } = await online(server, { retries: 2 });
    const failed = expect(connecting).rejects.toThrow("ECONNREFUSED");
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
    expect(server.dialed).toHaveLength(3);
    const again = sender.connect(server.connection());
    await vi.advanceTimersByTimeAsync(5000);
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await again).toBe(true);
    await sender.disconnect();
});

test("a session stopped while its error is handled keeps its address", async () => {
    const server = new FakeServer();
    server.accept = refuse;
    const nextConnection = vi.fn(() => server.connection("10.0.0.2"));
    let finish = () => {};
    const _errorHandler = () => new Promise<void>((resolve) => (finish = resolve));
    const { sender, connecting } = await online(server, { nextConnection }, { _errorHandler });
    await sender.disconnect();
    finish();
    await expect(connecting).rejects.toThrow("cancelled");
    await vi.advanceTimersByTimeAsync(1000);
    expect([nextConnection.mock.calls.length, sender.address?.ipAddress]).toEqual([0, "10.0.0.1"]);
});

test("refusals of a key that has just worked do not use up the attempts", async () => {
    const server = new FakeServer();
    const { sender } = await online(server, { isMainSender: true, reconnectRetries: 1 }, { _validateAuthKey: async () => false });
    server.answer = (request) => (request instanceof Api.help.GetNearestDc ? dc() : undefined);
    await vi.advanceTimersByTimeAsync(1000);
    server.refusal = unknownKey;
    const answer = sender.send(question());
    await vi.advanceTimersByTimeAsync(20_000);
    server.refusal = undefined;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await Promise.race([answer, "waiting"])).toBeInstanceOf(Api.NearestDc);
    await sender.disconnect();
});

test("a message sent during an outage waits only for those sent with it", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    const message = (text: string) => new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: text, randomId: bigInt(1) });
    sender.send(message("1")).catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    server.accept = refuse;
    server.drop();
    await vi.advanceTimersByTimeAsync(0);
    for (const text of ["2", "3"]) sender.send(message(text)).catch(() => {});
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(3000);
    const sent = server.requests.filter(({ name }) => name === "messages.SendMessage");
    const [first, second, third] = ["1", "2", "3"].map((text) => sent.find(({ request }) => request.message === text)!);
    expect([first.after, second.after, third.after]).toEqual([undefined, undefined, `${second.msgId}`]);
    await sender.disconnect();
});
