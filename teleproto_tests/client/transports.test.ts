import dns from "node:dns";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramClient } from "../../teleproto";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { SocksTransport, WebProxyTransport } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { LocalRelay } from "../network/transport/relay/localRelay";

const MINUTE = 60_000;

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const clientWith = (params: TelegramClientParams = {}) => new TelegramClient(new MemorySession(), 1, "hash", params);

test("connections know the time on the servers", () => {
    vi.useFakeTimers({ now: 1700000000000 });
    const client = clientWith();
    const connection = client._createConnection({ id: 2, ipAddress: "10.0.0.1", port: 443 });
    expect(connection.serverTime()).toBe(1700000000);
    client._serverClock.correct(1699999500, performance.now());
    vi.advanceTimersByTime(2000);
    expect(connection.serverTime()).toBe(1699999502);
});

test("a client that disconnects ends the session of its relay at once", async () => {
    vi.useFakeTimers();
    const relay = new LocalRelay();
    const client = clientWith({ transport: new WebProxyTransport({ server: "relay.example.com", secret: "00".repeat(16) }) });
    const socket = new client._transport.socket();
    const connecting = socket.connect(443, "");
    await vi.advanceTimersByTimeAsync(5);
    await connecting;
    await socket.close();
    expect(relay.calls).toHaveLength(2);
    await client.disconnect();
    expect([relay.calls.at(-1), vi.getTimerCount()]).toEqual([expect.stringContaining("DELETE session"), 0]);
});

test("a client looks for its proxy where it prefers to, and no more once it has stopped", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const addresses = [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }];
    const lookup = vi.spyOn(dns, "lookup").mockImplementation(((_name: string, _options: object, answer: Function) => answer(null, addresses)) as never);
    const dialed = vi.spyOn((await import("node:net")).default.Socket.prototype, "connect");
    const client = clientWith({ useIPV6: true, transport: new SocksTransport({ host: "localhost", port: 1, version: 5 }) });
    const socket = new client._transport.socket();
    await expect(socket.connect(443, "149.154.167.51")).rejects.toThrow();
    const [{ lookup: ours }] = dialed.mock.calls[0].flat() as unknown[] as { lookup: Function }[];
    const answer = vi.fn();
    ours("localhost", { all: true }, answer);
    expect(answer.mock.calls[0][1].map(({ family }: { family: number }) => family)).toEqual([6, 4]);
    const asked = lookup.mock.calls.length;
    await client.disconnect();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect([lookup.mock.calls.length, vi.getTimerCount()]).toEqual([asked, 0]);
});
