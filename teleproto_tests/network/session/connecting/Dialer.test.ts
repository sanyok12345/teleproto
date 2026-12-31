import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { AddressHealth } from "../../../../teleproto/network/dc/addresses/AddressHealth";
import type { Connection } from "../../../../teleproto/network/connection";
import { AttemptLimits } from "../../../../teleproto/network/session/connecting/AttemptLimits";
import { Dialer } from "../../../../teleproto/network/session/connecting/Dialer";
import type { Route } from "../../../../teleproto/network/session/connecting/Route";
import { SessionStopped } from "../../../../teleproto/network/session/SessionStopped";
import { sleep } from "../../../../teleproto/platform/timers";
import { transportError } from "../../fakeServer";

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
});
afterEach(() => void vi.useRealTimers());

interface Line {
    connectMs?: number;
    answerMs?: number;
    lastsMs?: number;
    connectError?: Error;
    answerError?: Error;
}

const refused = { connectError: new Error("ECONNREFUSED") };
const silent = { answerMs: Infinity };
const flooded = { answerError: transportError(-429) };

/** A dialer whose addresses are the given lines, taken in turn, and a record of what happens on them. */
function dialing(lines: Line[], { isProxied = false, isNeeded = false, timeoutMs = 10_000 } = {}) {
    const log: string[] = [];
    const healths = lines.map(() => new AddressHealth());
    let attempts = 0;
    const next = () => {
        const index = attempts++ % lines.length;
        const { connectMs = 0, answerMs = 100, lastsMs = Infinity, connectError, answerError } = lines[index];
        const dialedAt = Date.now();
        const say = (what: string) => void log.push(`${Math.round(Date.now() / 100) / 10} ${what} ${index + 1}`);
        const connection = {
            number: index + 1,
            connect: async () => {
                say("dial");
                if (connectMs) await sleep(connectMs);
                if (connectError) throw connectError;
            },
            send: async (packet: Buffer) => {
                expect([packet.readBigInt64LE(0), packet.readBigInt64LE(8), packet.length % 16]).toEqual([0n, 1n, 4]);
                say("ask");
            },
            recv: async () => {
                if (answerError) throw answerError;
                await (answerMs === Infinity ? new Promise(() => {}) : sleep(answerMs));
                const body = new Api.ResPQ({ nonce: bigInt(1), serverNonce: bigInt(2), pq: Buffer.alloc(8, 1), serverPublicKeyFingerprints: [] }).getBytes();
                const head = Buffer.alloc(20);
                head.writeInt32LE(body.length, 16);
                return Buffer.concat([head, body]);
            },
            disconnect: async () => say("close"),
            isConnected: () => Date.now() < dialedAt + lastsMs,
            toString: () => `line ${index + 1}`,
        };
        const needsCheck = healths.some((health) => health.failedRecently);
        return { connection: connection as unknown as Connection, health: healths[index], needsCheck, isDirect: !isProxied };
    };
    const route: Route = { isProxied, next };
    const life = new AbortController();
    const dialer = new Dialer({ route, limits: new AttemptLimits(), timeoutMs, signal: life.signal, isNeeded: () => isNeeded });
    /** Lets the clock run and tells what came of it: the number of the line and its round trip, or the error. */
    const dial = async (waitMs = 0) => {
        const outcome = dialer.dial(false).then(
            ({ connection, roundTripMs }) => [(connection as unknown as { number: number }).number, roundTripMs && Math.round(roundTripMs / 100) * 100],
            (error: Error) => error.message
        );
        await vi.advanceTimersByTimeAsync(waitMs);
        return Promise.race([outcome, "waiting"]);
    };
    return { dialer, life, dial, log, healths, only: (what: string) => log.filter((entry) => entry.includes(what)) };
}

test("while nothing fails there is one connection, and it is used at once", async () => {
    const { dial, log } = dialing([{}, {}]);
    expect(await dial(20_000)).toEqual([1, undefined]);
    expect(log).toEqual(["0 dial 1"]);
});

test("after a failure three addresses are checked at once and the first that answers is used", async () => {
    const { dial, log, only } = dialing([refused, silent, { answerMs: 300 }, { answerMs: 200 }, {}], { isNeeded: true });
    expect(await dial()).toBe("ECONNREFUSED");
    expect(await dial(1000)).toEqual([4, 200]);
    expect(only("dial")).toEqual(["0 dial 1", "0 dial 2", "0 dial 3", "0 dial 4"]);
    expect(only("ask 4")).toEqual(["0 ask 4", "0.2 ask 4"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(log.slice(-2)).toEqual(["10 close 2", "10.6 close 3"]);
});

test("a spare connection is used before a new one is made", async () => {
    const { dial, only } = dialing([refused, {}, { answerMs: 200 }, silent], { isNeeded: true });
    await dial();
    expect(await dial(5000)).toEqual([2, 100]);
    expect(await dial(20_000)).toEqual([3, 200]);
    expect([only("dial"), only("close 3")]).toEqual([["0 dial 1", "0 dial 2", "0 dial 3", "0 dial 4"], []]);
});

test("a spare connection that the other side has closed is not used", async () => {
    const { dial, only } = dialing([refused, {}, { answerMs: 200, lastsMs: 1000 }, silent, {}, {}, {}], { isNeeded: true });
    await dial();
    expect(await dial(5000)).toEqual([2, 100]);
    expect(await dial(5000)).toEqual([5, 100]);
    expect(only("close 3")).toEqual(["5 close 3"]);
});

test("spare connections to an address are not used once another one there was lost, but after a refusal they are", async () => {
    for (const [error, used] of [[new Error("lost"), 4], [transportError(-404), 2]] as const) {
        const { dialer, dial } = dialing([refused, {}, { answerMs: 200 }, { answerMs: 300 }, {}, {}, {}], { isNeeded: true });
        await dial();
        const first = dialer.dial(false);
        await vi.advanceTimersByTimeAsync(1000);
        dialer.keep(await first);
        dialer.blame(await first, error);
        expect(await dial()).toEqual([used, expect.any(Number)]);
    }
});

test("an address is checked by one connection at a time, so there are as many checks as addresses", async () => {
    for (const lines of [[{ answerMs: 300 }], [{ answerMs: 300 }, silent]]) {
        const { dial, healths, only } = dialing(lines, { isNeeded: true });
        for (const health of healths) health.failed();
        expect([await dial(1000), only("dial").length]).toEqual([[1, 300], lines.length]);
    }
});

test("a check has ten seconds of its own, however little a program allows for connecting", async () => {
    const { dial } = dialing([refused, { connectMs: 900, answerMs: 4900 }, silent, silent], { timeoutMs: 1000 });
    await dial();
    expect(await dial(12_000)).toEqual([2, 4900]);
});

test("a server that answers more slowly than that is given up", async () => {
    const { dial, log } = dialing([refused, { connectMs: 4000, answerMs: 5100 }, silent, silent]);
    await dial();
    await dial(16_000);
    expect(log.filter((entry) => entry.endsWith(" 2"))).toEqual(["1 dial 2", "5 ask 2", "10.1 ask 2", "15 close 2"]);
});

test("a proxy that is slow to answer is asked for one connection at a time", async () => {
    const { dial, only } = dialing([refused, { connectMs: 60_000 }], { isProxied: true });
    await dial();
    expect(await dial(9000)).toBe("waiting");
    expect(only("dial")).toEqual(["0 dial 1", "1 dial 2"]);
});

test("an address is not blamed for the failure of the proxy before it", async () => {
    const connectError = Object.assign(new Error("login refused"), { proxyFailed: true });
    const { dial, healths, only } = dialing([{ connectError }, { connectError }, {}], { isProxied: true, isNeeded: true });
    expect([await dial(), await dial(), await dial()]).toEqual(["login refused", "login refused", [3, undefined]]);
    expect([healths.some((health) => health.hasFailed), only("ask")]).toEqual([false, []]);
});

test("a connection that needs no check has ten seconds as well", async () => {
    const { dial, log } = dialing([{ connectMs: 60_000 }]);
    expect(await dial(10_000)).toBe("Connection to line 1 timed out after 10s");
    expect(log).toEqual(["0 dial 1", "10 close 1"]);
});

test("attempts that fail side by side count as one", async () => {
    const fails = (connectMs: number) => ({ ...refused, connectMs });
    const { dial, only } = dialing([refused, fails(1000), fails(2000), fails(3000), silent, silent, silent], { isNeeded: true });
    expect([await dial(), await dial(1000)]).toEqual(["ECONNREFUSED", "ECONNREFUSED"]);
    expect(await dial(9999)).toBe("waiting");
    expect(only("dial")).toEqual(["0 dial 1", "0 dial 2", "0 dial 3", "0 dial 4", "1 dial 5", "5 dial 6", "5 dial 7"]);
});

test.each([
    ["a direct line", false, [0, 1, 4, 8, 12, 20, 36]],
    ["a proxy", true, [0, 1, 4, 8, 16, 32, 48]],
])("while nobody needs the session the pauses grow between attempts over %s", async (_what, isProxied, seconds) => {
    const { dialer, only } = dialing(seconds.map(() => refused), { isProxied });
    const attempts = async () => {
        for (const _attempt of seconds) await dialer.dial(false).catch(() => {});
    };
    void attempts();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(only("dial").map((entry) => parseFloat(entry))).toEqual(seconds);
});

test("an attempt that succeeds ends the growing pause", async () => {
    const { dialer, only } = dialing([refused, refused, refused, {}, refused], { isProxied: true });
    const attempts = async () => {
        for (let i = 0; i < 5; i++) await dialer.dial(false).catch(() => {});
    };
    void attempts();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(only("dial").map((entry) => parseFloat(entry))).toEqual([0, 1, 4, 8, 9]);
});

test("a check that fails when nobody waits any more is forgotten", async () => {
    const { dial, healths } = dialing([refused, {}, silent, silent, {}], { isNeeded: true });
    await dial();
    expect(await dial(30_000)).toEqual([2, 100]);
    expect(healths.map((health) => [health.hasFailed, health.isGood])).toEqual([[true, false], [false, true], [true, false], [true, false], [false, true]]);
    expect(await dial()).toEqual([5, undefined]);
});

test("a server that has too many connections is left alone for some seconds", async () => {
    const { dial, only } = dialing([refused, flooded, flooded, flooded, {}, {}, {}], { isNeeded: true });
    await dial();
    expect(await dial()).toContain("429");
    expect(await dial(20_000)).toEqual([5, 100]);
    expect(only("dial").slice(1)).toEqual(["0 dial 2", "0 dial 3", "0 dial 4", "8 dial 5", "8 dial 6", "8 dial 7"]);
});

test("closing ends everything that is under way, and nothing begins after it", async () => {
    const { dialer, life, dial, healths, only } = dialing([refused, {}, { answerMs: 200 }, silent], { isNeeded: true });
    await dial();
    await dial(1000);
    const waiting = dial(5000);
    life.abort(new Error("Connection attempt cancelled"));
    await dialer.close();
    expect(await waiting).toEqual([3, 200]);
    expect(only("close")).toEqual(["0 close 1", "1 close 2", "1 close 3", "1 close 4"]);
    expect(healths.map((health) => health.hasFailed)).toEqual([true, false, false, false]);
    expect(await dial(60_000)).toBe("Connection attempt cancelled");
    expect([only("dial").length, vi.getTimerCount()]).toEqual([4, 0]);
});

test("a check that ends without a result leaves the address as it was", async () => {
    const { dialer, life, dial, healths } = dialing([refused, silent, silent, silent], { isNeeded: true });
    await dial();
    healths[2].failed();
    void dial(1000);
    const states = () => healths.map(({ isGood, hasFailed }) => (isGood ? "good" : hasFailed ? "failed" : "being checked"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(states()).toEqual(["failed", "being checked", "being checked", "being checked"]);
    life.abort(new Error("Connection attempt cancelled"));
    await dialer.close();
    expect(states()).toEqual(["failed", "good", "failed", "good"]);
});

test("an address is not left out for good because the proxy before it failed", async () => {
    const connectError = Object.assign(new Error("proxy is down"), { proxyFailed: true });
    const { dial, healths } = dialing([refused, { connectError }, {}], { isProxied: true, isNeeded: true });
    expect([await dial(), await dial(), healths[1].isGood]).toEqual(["ECONNREFUSED", "proxy is down", true]);
});

test("a route that knows no address ends the session for everybody who waits", async () => {
    const next = () => {
        throw new Error("no address");
    };
    const dialer = new Dialer({ route: { isProxied: false, next }, limits: new AttemptLimits(), timeoutMs: 1000, signal: new AbortController().signal, isNeeded: () => true });
    const end = await dialer.dial(false).catch((error) => error);
    expect([end instanceof SessionStopped, end.message, end.isBroken, vi.getTimerCount()]).toEqual([true, "no address", true, 0]);
});

test("the last attempt of a program is made with the address to end with", async () => {
    const asked: boolean[] = [];
    const next = (isLast: boolean) => {
        asked.push(isLast);
        const connection = { connect: async () => {}, disconnect: async () => {}, isConnected: () => true } as unknown as Connection;
        return { connection, health: new AddressHealth(), needsCheck: false, isDirect: true };
    };
    const dialer = new Dialer({ route: { isProxied: false, next }, limits: new AttemptLimits(), timeoutMs: 1000, signal: new AbortController().signal, isNeeded: () => true });
    for (const isLast of [false, true]) await dialer.dial(isLast);
    expect(asked).toEqual([false, true]);
});

test("a finished connection goes to whoever waits, or is kept for ten seconds", async () => {
    const { dialer, dial, only } = dialing([{}]);
    const open = await dialer.dial(false);
    dialer.keep(open);
    expect(await dial()).toEqual([1, undefined]);
    dialer.keep(open);
    await vi.advanceTimersByTimeAsync(9900);
    expect(only("close")).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect([only("close"), only("dial").length]).toEqual([["10 close 1"], 1]);
    expect([await dial(), only("dial").length]).toEqual([[1, undefined], 2]);
});
