import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { InvalidBufferError } from "../../../../teleproto/errors";
import { Logger } from "../../../../teleproto/extensions";
import { readHashed } from "../../../../teleproto/network/mtproto/keyExchange/exchangeCrypto";
import { KeyExchange } from "../../../../teleproto/network/mtproto/keyExchange/KeyExchange";
import { PlainSender } from "../../../../teleproto/network/mtproto/keyExchange/PlainSender";
import type { AuthKeyParams } from "../../../../teleproto/network/mtproto/keyExchange/exchangeSteps";
import type { Connection } from "../../../../teleproto/network/connection";
import { sha1 } from "../../ige";
import { KeyServer } from "../../keyServer";

const logger = new Logger("none" as never);
const refusing = { send: async () => {}, recv: async () => Promise.reject(new InvalidBufferError(Buffer.from("6cfeffff", "hex"))) } as unknown as Connection;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function meeting(params: AuthKeyParams = { dc: 2 }) {
    const server = await KeyServer.create();
    const exchange = new KeyExchange(logger, params, server.findKey);
    const run = (connection: Connection = server.connection()) => {
        const result = exchange.run(new PlainSender(connection, logger));
        result.catch(() => {});
        return result;
    };
    const names = () => server.packets.map(({ request }) => request.className);
    return { server, exchange, run, names };
}

const isRequest = (request: unknown, step: number) => request instanceof [Api.ReqPqMulti, Api.ReqDHParams, Api.SetClientDHParams][step];

test("both sides get the same key", async () => {
    const { server, run, names } = await meeting({ dc: -10002, expiresIn: 86_000 });
    const { authKey } = await run();
    expect(authKey.getKey()).toEqual(server.keys[0]);
    expect(names()).toEqual(["ReqPqMulti", "ReqDHParams", "SetClientDHParams"]);
    expect(server.inner[0]).toMatchObject({ className: "PQInnerDataTempDc", dc: -10002, expiresIn: 86_000, pq: server.pq });
});

test.each([0, 1, 2])("an exchange that broke at step %i goes on over the next connection", async (step) => {
    const { server, run } = await meeting();
    const connection = server.connection();
    let isBroken = false;
    server.onAnswer = (answer, request) => {
        if (isBroken || !isRequest(request, step)) return answer;
        isBroken = true;
        void connection.disconnect();
        return undefined;
    };
    await expect(run(connection)).rejects.toThrow("closed");
    const { authKey } = await run();
    expect(authKey.getKey()).toEqual(server.keys.at(-1));
    expect(server.packets).toHaveLength(4);
    expect(server.packets[step + 1].request.getBytes()).toEqual(server.packets[step].request.getBytes());
});

test("an exchange that the server refused or answered wrongly starts anew", async () => {
    const { server, run, names } = await meeting();
    server.onAnswer = (answer, request) => (isRequest(request, 1) ? Buffer.concat([answer.subarray(0, 60), Buffer.alloc(answer.length - 60)]) : answer);
    await expect(run()).rejects.toThrow();
    server.onAnswer = (answer) => answer;
    await expect(run(refusing)).rejects.toThrow("404");
    await run();
    expect(names()).toEqual(["ReqPqMulti", "ReqDHParams", "ReqPqMulti", "ReqDHParams", "SetClientDHParams"]);
    expect(server.packets[2].request.nonce.eq(server.packets[0].request.nonce)).toBe(false);
});

test("an exchange that broke, went on and was refused then starts anew too", async () => {
    const { server, run } = await meeting();
    const connection = server.connection();
    server.onAnswer = () => void connection.disconnect();
    await expect(run(connection)).rejects.toThrow("closed");
    await expect(run(refusing)).rejects.toThrow("404");
    server.onAnswer = (answer) => answer;
    await run();
    expect(server.packets[1].request.nonce.eq(server.packets[0].request.nonce)).toBe(false);
});

test("the first two answers have to come within 6 and 8 seconds, all of them within 10", async () => {
    const outcome = async (...delaysMs: number[]) => {
        const { server, run, names } = await meeting();
        server.onAnswer = async (answer) => {
            const delayMs = delaysMs.shift();
            if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
            return answer;
        };
        const first = run().then(() => "made", (error) => error.message);
        await vi.advanceTimersByTimeAsync(10_000);
        const result = await Promise.race([first, "waiting"]);
        const sent = names().length;
        run();
        await vi.advanceTimersByTimeAsync(0);
        const isRepeated = result !== "made" && server.packets[sent].request.nonce.eq(server.packets[sent - 1].request.nonce);
        return [result, isRepeated];
    };
    expect(await outcome(5_900, 2_000, 2_000)).toEqual(["made", false]);
    expect(await outcome(6_000)).toEqual(["The answer to ReqPqMulti came too late", false]);
    expect(await outcome(5_900, 2_100)).toEqual(["The answer to ReqDHParams came too late", false]);
    expect(await outcome(11_000)).toEqual(["ReqPqMulti got no answer within 10s", true]);
    expect(await outcome(5_000, 2_900, 3_000)).toEqual(["SetClientDHParams got no answer within 10s", true]);
});

test("a line that is too slow for the limits gets twice the time at the next attempt", async () => {
    const { server, run } = await meeting();
    server.onAnswer = async (answer) => {
        await new Promise((resolve) => setTimeout(resolve, 4_500));
        return answer;
    };
    const late = expect(run()).rejects.toThrow("The answer to ReqDHParams came too late");
    await vi.advanceTimersByTimeAsync(9_000);
    await late;
    const made = run();
    await vi.advanceTimersByTimeAsync(13_500);
    expect((await made).authKey.getKey()).toEqual(server.keys.at(-1));
});

test("an exchange that is not wanted any more ends at once and does not go on", async () => {
    const { server, exchange, names } = await meeting();
    server.onAnswer = () => undefined;
    const life = new AbortController();
    const running = exchange.run(new PlainSender(server.connection()), life.signal);
    running.catch(() => {});
    await vi.advanceTimersByTimeAsync(10);
    life.abort(new Error("enough"));
    await expect(running).rejects.toThrow("enough");
    expect([names(), vi.getTimerCount()]).toEqual([["ReqPqMulti"], 0]);
});

test("an exchange that is stopped while it calculates asks nothing more", async () => {
    const { server, names } = await meeting();
    const life = new AbortController();
    const findKey: typeof server.findKey = (offered) => {
        life.abort(new Error("enough"));
        return server.findKey(offered);
    };
    await expect(new KeyExchange(logger, undefined, findKey).run(new PlainSender(server.connection()), life.signal)).rejects.toThrow("enough");
    expect(names()).toEqual(["ReqPqMulti"]);
});

test("an exchange that is stopped does not wait for the public key of the server any longer", async () => {
    const { server } = await meeting();
    const exchange = new KeyExchange(logger, { dc: 203 }, () => new Promise(() => {}));
    const life = new AbortController();
    let end: unknown = "waits";
    exchange.run(new PlainSender(server.connection(), logger), life.signal).catch((error) => (end = error.message));
    await vi.advanceTimersByTimeAsync(100);
    life.abort(new Error("Disconnected"));
    await vi.advanceTimersByTimeAsync(0);
    expect([end, vi.getTimerCount()]).toEqual(["Disconnected", 0]);
});

test("a temporary key ends its lifetime after it was asked for", async () => {
    const { server, run } = await meeting({ dc: 2, expiresIn: 1000 });
    server.onAnswer = async (answer, request) => {
        if (isRequest(request, 1)) await new Promise((resolve) => setTimeout(resolve, 2000));
        return answer;
    };
    vi.setSystemTime(1_700_000_000_250);
    const exchange = run();
    await vi.advanceTimersByTimeAsync(2000);
    const { expiresAt, timeOffset } = await exchange;
    expect(expiresAt).toBe(1_700_000_000 + 1000 - 2);
    expect(timeOffset).toBeCloseTo(-2.25);
});

test("a server that sends a number too big to be a product of two keys is refused", async () => {
    for (const pq of ["0117ed48941a08f981", "97ed48941a08f981"]) {
        const { server, run } = await meeting();
        server.pq = Buffer.from(pq, "hex");
        await expect(run()).rejects.toThrow("pq is too big");
    }
});

test("a server that sends a prime number gets it back", async () => {
    const { server, run } = await meeting();
    server.pq = Buffer.from("1fffffffffffffff", "hex");
    await run();
    expect(server.inner[0]).toMatchObject({ pq: server.pq, p: Buffer.from([1]), q: server.pq });
});

test("a server whose keys are all unknown is refused", async () => {
    const { server } = await meeting();
    const findKey = vi.fn().mockResolvedValue(undefined);
    await expect(new KeyExchange(logger, undefined, findKey).run(new PlainSender(server.connection()))).rejects.toThrow("Could not find a valid key");
    expect(findKey.mock.calls).toEqual([[[server.fingerprint]]]);
});

test.each<[string, (data: Api.ServerDHInnerData) => void, string]>([
    ["a prime that is too short", (data) => void (data.dhPrime = data.dhPrime.subarray(1)), "dh_prime has a wrong length"],
    ["a prime with a zero in front", (data) => void (data.dhPrime = Buffer.concat([Buffer.alloc(1), data.dhPrime])), "dh_prime has a wrong length"],
    ["a number that is no prime", (data) => void (data.dhPrime = Buffer.concat([data.dhPrime.subarray(0, 255), Buffer.from([0x61])])), "dh_prime is not a safe prime"],
    ["a generator that does not fit", (data) => void (data.g = 2), "does not generate a subgroup"],
    ["a public number that gives the secret away", (data) => void (data.gA = Buffer.from([1])), "g_a is out of the allowed range"],
    ["a wrong nonce", (data) => void (data.nonce = data.nonce.add(1)), "Invalid nonce"],
    ["a wrong server nonce", (data) => void (data.serverNonce = data.serverNonce.add(1)), "Invalid server nonce"],
])("a server that sends %s is refused", async (_what, change, message) => {
    const { server, run } = await meeting();
    server.changeNumbers = change;
    await expect(run()).rejects.toThrow(message);
    expect(server.keys).toEqual([]);
});

test("a proof of the new key that does not fit is refused", async () => {
    const { server, run } = await meeting();
    server.onAnswer = (answer, request) => {
        if (isRequest(request, 2)) answer[answer.length - 1] ^= 1;
        return answer;
    };
    await expect(run()).rejects.toThrow("Invalid new nonce hash");
});

test("an answer has to match its hash and may be followed by less than one block", async () => {
    const pong = new Api.Pong({ msgId: bigInt(1), pingId: bigInt(2) }).getBytes();
    const answer = (hash: Buffer, padding: number) => Buffer.concat([hash, pong, Buffer.alloc(padding)]);
    expect(await readHashed(answer(sha1(pong), 15))).toBeInstanceOf(Api.Pong);
    await expect(readHashed(answer(Buffer.alloc(20), 0))).rejects.toThrow("Invalid hash");
    await expect(readHashed(answer(sha1(pong), 16))).rejects.toThrow("Invalid hash");
});
