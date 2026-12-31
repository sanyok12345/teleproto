import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SocketFactory } from "../../../../teleproto/network";
import { WebProxyTransport, type WebProxyOptions } from "../../../../teleproto/network/transport";
import { createWebProxySocket } from "../../../../teleproto/network/transport/WebProxyTransport";
import { BYE, CLOSE, DATA, HANGS, HELLO, LocalRelay, OPEN, PING, PONG, WINDOW, frame, u32, type Mode } from "./localRelay";

const OPTIONS = { server: "relay.example.com", secret: "00".repeat(16) };
const MODES: Mode[] = ["https", "https-lanes", "websocket", "websocket-lanes"];
const MB = 1024 * 1024;

beforeEach(() => void vi.useFakeTimers());

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const routeTo = (relay: LocalRelay, options: Partial<WebProxyOptions> = {}) => new WebProxyTransport({ ...OPTIONS, webSocket: relay.WebSocket, ...options }).resolve();

async function dial(relay: LocalRelay, route: { socket: SocketFactory; release?(): unknown } = routeTo(relay)) {
    const socket = new route.socket();
    const connecting = socket.connect(443, "");
    connecting.catch(() => {});
    await later(5);
    return { socket, connecting, route };
}

async function failureOf(work: Promise<unknown>): Promise<string> {
    const failure = work.then(() => "no failure", (error: Error) => error.message);
    await later(5);
    return failure;
}

test.each(MODES)("streams share a relay and carry bytes both ways (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    const { socket: first, connecting, route } = await dial(relay);
    await connecting;
    const { socket: second } = await dial(relay, route);
    relay.onFrame = ({ type, id, payload }) => type === DATA && relay.say(frame(DATA, id, `${id}:${payload}`));
    first.write(Buffer.from("one"));
    second.write(Buffer.from("two"));
    await later(5);
    expect([String(await first.readExactly(5)), String(await second.readExactly(5))]).toEqual(["1:one", "2:two"]);
    expect(relay.calls).toEqual(["0: GET page", "0: POST session"]);
    const lanes = relay.frames.filter(({ id }) => id).map(({ id, lane }) => `${id} on ${lane}`);
    expect([...new Set(lanes)]).toEqual(mode.endsWith("lanes") ? ["1 on 1", "2 on 2"] : ["1 on 0", "2 on 0"]);
    await later(30);
    await first.close();
    await later(5);
    second.write(Buffer.from("three"));
    await later(5);
    expect(String(await second.readExactly(7))).toBe("2:three");
    expect(relay.said.filter((words) => words.startsWith(`${CLOSE}:`))).toEqual([`${CLOSE}:1`]);
    await route.release!();
    await expect(second.readExactly(1)).rejects.toThrow("closed");
    expect([relay.calls.at(-1), relay.sockets.every(({ isClosed }) => isClosed), vi.getTimerCount()]).toEqual([expect.stringContaining("DELETE session"), true, 0]);
});

test.each(MODES)("data that comes together with the end of a stream is still read (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    const { socket, route } = await dial(relay);
    relay.onFrame = ({ type, id }) => type === DATA && relay.say(frame(DATA, id, "last words"), frame(CLOSE, id));
    socket.write(Buffer.from("hi"));
    await later(10);
    expect(String(await socket.readExactly(10))).toBe("last words");
    await expect(socket.readExactly(1)).rejects.toThrow("closed");
    expect(() => socket.write(Buffer.from("late"))).toThrow("closed");
    expect((await dial(relay, route)).socket).toBeDefined();
    expect(relay.calls).toHaveLength(2);
    await route.release!();
});

test.each(MODES)("a stream sends as much as the relay allows, in pieces of 64 KB and batches of its size (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    relay.batchLimit = 200_000;
    const { socket, route } = await dial(relay);
    const file = Buffer.alloc(5 * MB, "abcdefg");
    socket.write(file);
    await later(1000);
    expect(relay.heardOn(1).length).toBe(4 * MB);
    relay.say(frame(WINDOW, 1, u32(2 * MB)));
    await later(1000);
    expect(relay.heardOn(1).equals(file)).toBe(true);
    const batches = mode.startsWith("websocket") ? relay.sends : relay.ups.map(({ bytes }) => bytes);
    expect(Math.max(...batches)).toBeLessThanOrEqual(200_000);
    expect(Math.max(...relay.frames.map(({ payload }) => payload.length))).toBe(64 * 1024);
    await route.release!();
});

test.each(MODES)("a stream closes behind everything that was written to it (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    const { socket, route } = await dial(relay);
    socket.write(Buffer.from("request"));
    await later(0);
    await socket.close();
    await later(5);
    expect(relay.said).toEqual([`${HELLO}:0:1`, `${OPEN}:1`, `${DATA}:1:7`, `${CLOSE}:1`]);
    await route.release!();
});

test("a lane of its own closes behind the last frame of its stream", async () => {
    const relay = new LocalRelay("websocket-lanes");
    const { socket, route } = await dial(relay);
    await dial(relay, route);
    await socket.close();
    await later(1);
    expect([relay.said.at(-1), relay.sockets.map(({ isClosed }) => isClosed)]).toEqual([`${CLOSE}:1`, [true, false]]);
    await route.release!();
});

test("a returned window does not wait behind all that a stream has to send", async () => {
    const relay = new LocalRelay();
    relay.batchLimit = 200_000;
    const { socket, route } = await dial(relay);
    relay.say(frame(DATA, 1, Buffer.alloc(300_000)));
    await later(1);
    socket.write(Buffer.alloc(4 * MB));
    await later(0);
    await socket.readExactly(300_000);
    await later(1000);
    const heard = relay.frames.map(({ type }) => type);
    expect(heard.indexOf(WINDOW)).toBeLessThan(10);
    expect(heard.length).toBeGreaterThan(60);
    await route.release!();
});

test("read bytes are returned to the relay in batches", async () => {
    const relay = new LocalRelay();
    const { socket } = await dial(relay);
    relay.say(...Array.from({ length: 1500 }, () => frame(DATA, 1, Buffer.alloc(200))));
    await later(1);
    for (let i = 0; i < 1500; i++) await socket.readExactly(200);
    await later(18);
    expect(relay.said).toEqual([`${HELLO}:0:1`, `${OPEN}:1`, `${WINDOW}:1:262200`]);
    await later(3);
    expect(relay.said.slice(3)).toEqual([`${WINDOW}:1:${300_000 - 262_200}`]);
});

test("the relay may allow more than the first window", async () => {
    const relay = new LocalRelay();
    const { socket } = await dial(relay);
    relay.say(frame(WINDOW, 1, u32(0xffffffff)), frame(DATA, 1, "ok"));
    await later(1);
    expect(String(await socket.readExactly(2))).toBe("ok");
});

test("a stream takes no more than its window", async () => {
    const relay = new LocalRelay();
    const { socket } = await dial(relay);
    for (const size of [MB, MB, MB, MB, 1]) relay.say(frame(DATA, 1, Buffer.alloc(size)));
    await later(5);
    expect((await socket.readExactly(4 * MB)).length).toBe(4 * MB);
    expect(await failureOf(socket.readExactly(1))).toContain("receive window exceeded");
});

test("a read may ask for more than has come, or for more than a window", async () => {
    const relay = new LocalRelay();
    const { socket } = await dial(relay);
    const reading = socket.readExactly(5 * MB);
    for (let i = 0; i < 5; i++) {
        relay.say(frame(DATA, 1, Buffer.alloc(MB, i)));
        await later(30);
    }
    const data = await reading;
    expect([data.length, data[0], data[5 * MB - 1]]).toEqual([5 * MB, 0, 4]);
    relay.say(frame(DATA, 1, "abc"));
    await later(1);
    expect([String(await socket.read(2)), String(await socket.read(9)), (await socket.read(0)).length]).toEqual(["ab", "c", 0]);
    for (const size of [-1, 0.5, NaN]) await expect(socket.read(size)).rejects.toThrow(RangeError);
});

test.each<Mode>(["https", "https-lanes", "websocket"])("a ping is answered with its own bytes (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    const { route } = await dial(relay);
    relay.say(frame(PING, 0, "tick"));
    await later(5);
    expect(relay.frames.at(-1)).toMatchObject({ type: PONG, id: 0, payload: Buffer.from("tick") });
    await route.release!();
});

test.each([
    ["says goodbye", [frame(BYE, 0)], "ended the session"],
    ["sends a ping of more than 64 bytes", [frame(PING, 0, Buffer.alloc(65))], "Oversized"],
    ["speaks about a stream that never was", [frame(DATA, 7, "x")], "Unknown WEB proxy stream"],
    ["sends data without data", [frame(DATA, 1)], "Invalid WEB proxy stream frame"],
    ["returns a window of nothing", [frame(WINDOW, 1, u32(0))], "Invalid WEB proxy stream frame"],
    ["sends an unknown frame", [frame(9, 1)], "Invalid WEB proxy stream frame"],
    ["sends half a frame", [frame(DATA, 1, "whole").subarray(0, 10)], "Invalid WEB proxy frame length"],
    ["sends a frame of more than a megabyte", [frame(DATA, 1, Buffer.alloc(MB + 1))], "Invalid WEB proxy frame length"],
])("a relay that %s ends all streams with the reason", async (_name, frames, message) => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay);
    const { socket: another } = await dial(relay, route);
    relay.lane(0).say(Buffer.concat(frames));
    await later(1);
    expect([await failureOf(socket.readExactly(1)), await failureOf(another.readExactly(1))]).toEqual([expect.stringContaining(message), expect.stringContaining(message)]);
    expect(relay.calls.at(-1)).toMatch("DELETE session");
});

test("frames that crossed the end of a stream are ignored", async () => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay);
    const { socket: another } = await dial(relay, route);
    await socket.close();
    relay.say(frame(DATA, 1, "late"), frame(WINDOW, 1, u32(5)), frame(CLOSE, 1), frame(DATA, 2, "ok"));
    await later(1);
    expect(String(await another.readExactly(2))).toBe("ok");
});

test("a lane carries the frames of its own stream only", async () => {
    const relay = new LocalRelay("https-lanes");
    const { socket, route } = await dial(relay);
    await dial(relay, route);
    relay.onFrame = () => {};
    socket.write(Buffer.from("x"));
    await later(1);
    relay.lane(1).say(frame(DATA, 2, "foreign"));
    expect(await failureOf(socket.readExactly(1))).toContain("Cross-lane");
});

test("a lane of its own ends when the relay says so", async () => {
    const relay = new LocalRelay("https-lanes");
    const { socket, route } = await dial(relay, routeTo(relay, { maxStreams: 1 }));
    socket.write(Buffer.from("x"));
    await later(5);
    await socket.close();
    await later(5);
    expect(await failureOf(new route.socket().connect(443, ""))).toContain("stream limit");
    relay.lane(1).close();
    await later(5);
    const { connecting } = await dial(relay, route);
    await expect(connecting).resolves.toBeUndefined();
    await route.release!();
});

test("a lane that breaks takes only its own stream with it", async () => {
    const relay = new LocalRelay("websocket-lanes");
    const { socket, route } = await dial(relay);
    const { socket: another } = await dial(relay, route);
    relay.socketOf(1)!.close();
    expect(await failureOf(socket.readExactly(1))).toContain("closed");
    relay.say(frame(DATA, 2, "ok"));
    await later(1);
    expect(String(await another.readExactly(2))).toBe("ok");
    await route.release!();
});

test("a WebSocket that breaks ends all streams of the relay", async () => {
    const relay = new LocalRelay("websocket");
    const { socket, route } = await dial(relay);
    relay.sockets[0].close();
    expect(await failureOf(socket.readExactly(1))).toContain("closed");
    expect(relay.calls.at(-1)).toMatch("DELETE session");
    await route.release!();
});

test.each<Mode>(["websocket", "websocket-lanes"])("a WebSocket whose buffer is full is waited for (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    const { socket, route } = await dial(relay);
    const { length } = relay.sends;
    const carrier = relay.sockets.at(-1)!;
    carrier.bufferedAmount = relay.batchLimit;
    socket.write(Buffer.from("x"));
    await later(500);
    expect(relay.sends).toHaveLength(length);
    carrier.bufferedAmount = 0;
    await later(20);
    expect(String(relay.heardOn(1))).toBe("x");
    await route.release!();
});

test("a request that fails is repeated with the same number", async () => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay);
    let failures = 0;
    relay.onCall = (name) => (name === "up" && failures < 3 ? (failures++, new TypeError("fetch failed")) : undefined);
    socket.write(Buffer.from("one"));
    await later(250 + 500 + 1000 - 5);
    expect(relay.ups.map(({ sequence }) => sequence)).toEqual(["1"]);
    await later(10);
    expect([relay.ups.map(({ sequence }) => sequence), String(relay.heardOn(1))]).toEqual([["1", "2"], "one"]);
    relay.onCall = (name) => (name === "up" && failures++ < 100 ? new TypeError("fetch failed") : undefined);
    socket.write(Buffer.from("two"));
    await later(10_000);
    expect(await failureOf(socket.readExactly(1))).toContain("HTTP request failed");
    await route.release!();
});

test.each([
    [{ "Retry-After": "2" }, 2000],
    [{ "Retry-After": "0" }, 250],
    [{ "Retry-After": "600" }, 30_000],
    [{}, 250],
])("a relay that is busy is asked again after its pause: %o", async (headers, pauseMs) => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay);
    relay.say(frame(DATA, 1, "hello"));
    await later(1);
    relay.onCall = (name) => (name === "up" ? { status: 503, headers: headers as Record<string, string> } : undefined);
    socket.write(Buffer.from("x"));
    await later(1);
    relay.onCall = () => {};
    await later(pauseMs - 5);
    expect(relay.heardOn(1)).toHaveLength(0);
    await later(10);
    expect(String(relay.heardOn(1))).toBe("x");
    await route.release!();
});

test.each([
    ["page", { status: 403 }, "bootstrap rejected"],
    ["page", { status: 200, body: "<html>" }, "Invalid WEB proxy token"],
    ["page", { status: 200, body: `bootstrap = "${"A".repeat(43)}"; carrierMode = "pigeon"; batchLimit = 1048576;` }, "Unsupported WEB proxy bootstrap format"],
    ["page", { status: 200, body: `bootstrap = "${"A".repeat(43)}"; carrierMode = "https"; batchLimit = 63;` }, "Unsupported WEB proxy bootstrap format"],
    ["POST session", { status: 401 }, "session rejected"],
    ["POST session", { status: 200, headers: { "X-Session-Token": "short" } }, "Invalid WEB proxy token"],
    ["POST session", { status: 200, headers: { "X-Session-Token": "A".repeat(43), "X-Carrier-Mode": "websocket" } }, "carrier mismatch"],
    ["POST session", { status: 200, headers: { "X-Session-Token": "A".repeat(43), "X-Carrier-Mode": "https", "X-Down-Cursor": "1" }, body: frame(17, 0) }, "Invalid WEB proxy welcome"],
])("no stream opens when the answer to %s is %o", async (call, reply, message) => {
    const relay = new LocalRelay();
    relay.onCall = (name) => (name === call ? reply : undefined);
    const { connecting, route } = await dial(relay);
    expect(await failureOf(connecting)).toContain(message);
    const hasSession = "headers" in reply && reply.headers["X-Session-Token"].length === 43;
    expect(relay.calls.some((line) => line.endsWith("DELETE session"))).toBe(hasSession);
    await route.release!();
    expect(vi.getTimerCount()).toBe(0);
});

test.each([
    ["down", { status: 200, headers: { "X-Down-Cursor": "5" }, body: frame(DATA, 1, "x") }, "downlink cursor"],
    ["down", { status: 204, headers: { "X-Down-Cursor": "5" } }, "downlink cursor"],
    ["down", { status: 401 }, "downlink rejected"],
    ["up", { status: 204, headers: { "X-Up-Ack": "7" } }, "uplink rejected"],
])("an answer to %s that does not fit ends the relay: %o", async (call, reply, message) => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay);
    relay.onCall = (name) => (name === call ? reply : undefined);
    relay.say(frame(PING, 0));
    socket.write(Buffer.from("x"));
    expect(await failureOf(socket.readExactly(1))).toContain(message);
    await route.release!();
});

test("one relay session serves the connections that follow each other", async () => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay);
    await socket.close();
    await later(19_000);
    const next = await dial(relay, route);
    await later(19_000);
    await next.connecting;
    expect(relay.calls).toEqual(["0: GET page", "0: POST session"]);
    expect(relay.said).toEqual([`${HELLO}:0:1`, `${OPEN}:1`, `${CLOSE}:1`, `${OPEN}:2`]);
    await next.socket.close();
    await later(20_000);
    expect([relay.calls.at(-1), vi.getTimerCount()]).toEqual([expect.stringContaining("DELETE session"), 0]);
});

test("sockets made without a client end the relay session with the last of them", async () => {
    const relay = new LocalRelay();
    const { socket } = await dial(relay, createWebProxySocket(OPTIONS));
    await socket.close();
    expect(relay.calls.at(-1)).toMatch("DELETE session");
});

test("a relay that does not answer the first data is given up after ten seconds", async () => {
    const relay = new LocalRelay();
    const { socket } = await dial(relay);
    socket.write(Buffer.from("hi"));
    const answer = socket.readExactly(1);
    answer.catch(() => {});
    await later(9_900);
    expect(relay.calls).toHaveLength(2);
    await later(1_100);
    await expect(answer).rejects.toThrow("does not answer");
    expect(relay.calls.at(-1)).toMatch("DELETE session");
});

test.each<[Mode, string]>([
    ["https", "deadline exceeded"],
    ["websocket", "stalled"],
])("a relay that has answered once may be silent, but not leave data unsent for ninety seconds (%s)", async (mode, message) => {
    const relay = new LocalRelay(mode);
    const { socket, route } = await dial(relay);
    relay.say(frame(DATA, 1, "hello"));
    await later(5);
    await socket.readExactly(5);
    await later(60 * 60_000);
    relay.onCall = (name) => (name === "up" ? HANGS : undefined);
    for (const carrier of relay.sockets) carrier.bufferedAmount = 1;
    socket.write(Buffer.from("x"));
    const answer = failureOf(socket.readExactly(1));
    await later(89_000);
    expect(relay.calls).toHaveLength(2);
    await later(3_000);
    expect(await answer).toContain(message);
    await route.release!();
});

test("the pauses between attempts to start a relay grow from two to thirty seconds", async () => {
    const relay = new LocalRelay();
    relay.onCall = (name) => (name === "POST session" ? { status: 403 } : undefined);
    const route = routeTo(relay);
    let isRefused = true;
    const dialing = (async () => {
        for (let attempt = 0; attempt < 20 && isRefused; attempt++) await new route.socket().connect(443, "").catch(() => {});
    })();
    await later(89_000);
    relay.onCall = () => {};
    isRefused = false;
    await later(2_000);
    await dialing;
    const pages = relay.calls.filter((call) => call.endsWith("GET page"));
    expect(pages.map((call) => Math.round(parseFloat(call)))).toEqual([0, 2, 6, 14, 30, 60, 90]);
    await route.release!();
});

test("a relay has forty-five seconds to start, or as long as the program says", async () => {
    for (const [options, seconds] of [[{}, 45], [{ connectTimeoutMs: 3000 }, 3]] as const) {
        const relay = new LocalRelay();
        relay.onCall = (name) => (name === "page" ? { status: 503, headers: { "Retry-After": "1" } } : undefined);
        const { connecting, route } = await dial(relay, routeTo(relay, options));
        const ended = vi.fn();
        void connecting.catch(({ message }) => ended(message));
        await later(seconds * 1000 - 10);
        expect(ended).not.toHaveBeenCalled();
        await later(20);
        expect(ended.mock.calls).toEqual([["WEB proxy startup timed out"]]);
        await route.release!();
    }
});

test.each(MODES)("a relay can be left at every moment of its start (%s)", async (mode) => {
    const outcomes = new Set<string>();
    for (let steps = 0; steps < 120; steps++) {
        const relay = new LocalRelay(mode);
        const route = routeTo(relay);
        const connecting = new route.socket().connect(443, "").then(() => "open", (error: Error) => error.message);
        vi.advanceTimersByTime(1);
        for (let i = 0; i < steps; i++) await undefined;
        await route.release!();
        await later(1);
        outcomes.add(`${await connecting} after ${relay.frames.length} frames`);
        const heard = relay.frames.length;
        await later(100_000);
        expect([relay.frames.length, relay.sockets.every(({ isClosed }) => isClosed), vi.getTimerCount()]).toEqual([heard, true, 0]);
    }
    const closed = "WEB proxy connection closed";
    expect([...outcomes]).toEqual(expect.arrayContaining([`${closed} after 0 frames`, `${closed} after 1 frames`, "open after 2 frames"]));
});

test.each<Mode>(["websocket", "websocket-lanes"])("a WebSocket that is closed while it opens finds somebody who hears of its error (%s)", async (mode) => {
    const relay = new LocalRelay(mode);
    relay.opensSockets = false;
    const { socket, route } = await dial(relay);
    if (mode === "websocket-lanes") socket.write(Buffer.from("hi"));
    await later(5);
    await route.release!();
    expect(relay.sockets.map(({ isClosed, onerror }) => [isClosed, !!onerror])).toEqual([[true, true]]);
});

test("no more streams open than allowed", async () => {
    const relay = new LocalRelay();
    const { socket, route } = await dial(relay, routeTo(relay, { maxStreams: 2 }));
    await dial(relay, route);
    const { connecting } = await dial(relay, route);
    expect(await failureOf(connecting)).toContain("stream limit reached");
    await socket.close();
    await expect((await dial(relay, route)).connecting).resolves.toBeUndefined();
    await route.release!();
});

test("a socket that is closed while the relay starts opens nothing", async () => {
    const relay = new LocalRelay();
    const route = routeTo(relay);
    const socket = new route.socket();
    const connecting = failureOf(socket.connect(443, ""));
    await socket.close();
    expect(await connecting).toContain("closed");
    expect(relay.said).toEqual([`${HELLO}:0:1`]);
    await expect(socket.connect(443, "")).rejects.toThrow("cannot be reused");
    await route.release!();
});

test.each([
    [{ server: "relay.example.com" }, "https://relay.example.com/"],
    [{ server: "https://Relay.Example.com./" }, "https://relay.example.com/"],
    [{ server: "relay.example.com/some/path" }, "https://relay.example.com/some/path/"],
])("the address of a relay: %o", async (options, base) => {
    const relay = new LocalRelay();
    const urls: string[] = [];
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (urls.push(url), answer(url, init)));
    const { route } = await dial(relay, routeTo(relay, options));
    expect(urls[0]).toMatch(new RegExp(`^${base}\\?bridge=[A-Za-z0-9_-]{43}$`));
    expect(urls[1]).toBe(`${base}api/v1/session`);
    expect(route).toMatchObject({ clientProxy: { address: "relay.example.com", port: 443 }, tunnel: true });
    await route.release!();
});

test.each([
    [{ server: "" }, "hostname"],
    [{ server: "10.0.0.1" }, "DNS hostname"],
    [{ server: "localhost" }, "DNS hostname"],
    [{ server: "relay.example.com:8443" }, "hostname"],
    [{ server: "relay.example.com/../x" }, "canonical base path"],
    [{ secret: "zz zz" }, "secret encoding"],
    [{ secret: `ee${"00".repeat(16)}61` }, "fake TLS secrets are unsupported"],
    [{ secret: "00".repeat(15) }, "plain or dd secret"],
    [{ maxStreams: 0 }, "limit"],
    [{ maxStreams: 257 }, "256"],
    [{ connectTimeoutMs: 1.5 }, "limit"],
])("options that cannot work are refused at once: %o", (options, message) => {
    expect(() => new WebProxyTransport({ ...OPTIONS, ...options }).resolve()).toThrow(message);
});

test("a secret may be written in every known way", () => {
    const key = Buffer.alloc(16, 0xfb);
    const padded = Buffer.concat([Buffer.from([0xdd]), key]);
    const marked = Buffer.concat([Buffer.from([0x70]), key]);
    const secrets = [key.toString("hex"), key.toString("base64"), key.toString("base64url"), marked.toString("base64url"), padded.toString("hex"), padded.toString("base64url")];
    const read = secrets.map((secret) => createWebProxySocket({ ...OPTIONS, secret }).secret);
    expect(read).toEqual([...Array(4).fill(key.toString("hex")), ...Array(2).fill(padded.toString("hex"))]);
});
