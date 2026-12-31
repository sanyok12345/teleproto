import net from "node:net";
import tls from "node:tls";
import { afterEach, expect, test, vi } from "vitest";
import { isIP as isBrowserIP } from "../../../teleproto/platform/net/ip";
import { connect, httpConnect } from "../../../teleproto/platform/net/node";
import { localCertificate } from "../../network/transport/localCertificate";
import { listen } from "../../network/transport/localProxy";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

const REFUSES = { address: "::1", family: 6 };
const LOOPBACK = { address: "127.0.0.1", family: 4 };

const throughProxy = (address: { host: string; port: number }) =>
    httpConnect({ ...address, tls: true, addresses: [REFUSES, LOOPBACK], target: "10.0.0.1:443", headers: {}, timeoutMs: 1000, timeoutError: () => new Error("late") });

test("the addresses of a host are tried in turn, a second each", async () => {
    const dialed = vi.spyOn(net.Socket.prototype, "connect");
    const { port } = await listen(() => {});
    const reached = vi.fn();
    const socket = await connect({ host: "localhost", port, addresses: [REFUSES, LOOPBACK], onConnected: reached });
    expect(reached.mock.calls).toEqual([["127.0.0.1"]]);
    expect(dialed.mock.calls[0].flat()[0]).toMatchObject({ autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1000 });
    socket.destroy();
});

test("a system that cannot try several addresses gets the first of them", async () => {
    const dialed = vi.spyOn(net.Socket.prototype, "connect").mockReturnThis();
    const attempt = new AbortController();
    const connecting = connect({ host: "localhost", port: 1, addresses: [REFUSES, LOOPBACK], signal: attempt.signal });
    const { lookup } = dialed.mock.calls[0].flat()[0] as unknown as { lookup: net.LookupFunction };
    const answer = vi.fn();
    lookup("localhost", {}, answer);
    expect(answer.mock.calls).toEqual([[null, "::1", 6]]);
    attempt.abort(new Error("enough"));
    await expect(connecting).rejects.toThrow("enough");
});

test("without addresses the system finds the host as it always did", async () => {
    const dialed = vi.spyOn(net.Socket.prototype, "connect");
    const { host, port } = await listen(() => {});
    (await connect({ host, port })).destroy();
    expect(dialed.mock.calls[0].flat()[0]).toEqual({ host, port });
});

test("an attempt ends with the reason it was given up for", async () => {
    const { host, port } = await listen(() => {});
    const attempt = new AbortController();
    const connecting = connect({ host, port, signal: attempt.signal });
    attempt.abort(new Error("no longer needed"));
    await expect(connecting).rejects.toThrow("no longer needed");
    const dialed = vi.spyOn(net.Socket.prototype, "connect");
    await expect(connect({ host, port, signal: attempt.signal })).rejects.toThrow("no longer needed");
    expect(dialed).not.toHaveBeenCalled();
});

test("an attempt fails with the last reason when no address lets us in", async () => {
    const reached = vi.fn();
    const failure = connect({ host: "localhost", port: 1, addresses: [REFUSES, LOOPBACK], onConnected: reached });
    await expect(failure).rejects.toMatchObject({ code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:1" });
    expect(reached).not.toHaveBeenCalled();
});

test("nothing is left of an attempt once the socket is open", async () => {
    const { host, port } = await listen(() => {});
    const attempt = new AbortController();
    const removed = vi.spyOn(attempt.signal, "removeEventListener");
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const socket = await connect({ host, port, signal: attempt.signal, timeoutMs: 12_345 });
    attempt.abort();
    const timer = timeout.mock.results[timeout.mock.calls.findIndex(([, ms]) => ms === 12_345)].value as NodeJS.Timeout & { _destroyed?: boolean };
    expect([socket.destroyed, removed.mock.calls.length, timer._destroyed]).toEqual([false, 1, true]);
    socket.destroy();
});

test("a proxy can be spoken to over TLS, and its certificate has to fit its name", async () => {
    const names: (string | false)[] = [];
    const server = tls.createServer(localCertificate, (socket) => {
        names.push((socket as { servername?: string | false }).servername ?? false);
        socket.on("error", () => {});
        socket.once("data", () => socket.write("HTTP/1.1 200 OK\r\n\r\n"));
        socket.on("data", (words) => String(words) === "hello" && socket.write("world"));
    });
    server.on("tlsClientError", () => {});
    const address = await listen((socket) => server.emit("connection", socket));
    await expect(throughProxy({ ...address, host: "localhost" })).rejects.toThrow(/certificate/);
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const { socket } = await throughProxy({ ...address, host: "localhost" });
    socket.write("hello");
    expect(String(await new Promise((resolve) => socket.once("data", resolve)))).toBe("world");
    socket.destroy();
    const { socket: another } = await httpConnect({ ...address, tls: true, target: "10.0.0.1:443", headers: {}, timeoutMs: 1000, timeoutError: () => new Error("late") });
    another.destroy();
    expect(names).toEqual(["localhost", false]);
});

test("addresses are told from names without the help of the system", () => {
    const hosts = ["149.154.167.51", "256.1.1.1", "1.2.3", "2001:67c:4e8:f002::a", "::ffff:149.154.167.51", "::", "2001:db8::1::2", "fe80::1%en0", "dc.test", ""];
    expect(hosts.map(isBrowserIP)).toEqual(hosts.map(net.isIP));
});
