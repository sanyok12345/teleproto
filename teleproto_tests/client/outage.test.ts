import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../teleproto";
import type { DcAddress } from "../../teleproto/network";
import { FakeServer, clientOf, config } from "../network/fakeServer";

const START = 1_800_000_000_000;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
});
afterEach(() => void vi.useRealTimers());

const refuse = () => {
    throw new Error("ECONNREFUSED");
};

function started(options = {}) {
    const server = new FakeServer();
    const dials: string[] = [];
    server.accept = refuse;
    server.answer = (request) => (request instanceof Api.help.GetConfig ? config() : undefined);
    const client = clientOf(server, options);
    client._log.setLevel("none" as never);
    client.session.setDC(2, "149.154.167.51", 443);
    vi.spyOn(client, "_createConnection").mockImplementation(({ ipAddress, port }: DcAddress) => {
        dials.push(`${Math.floor((Date.now() - START) / 1000)} ${ipAddress.includes(":") ? "IPv6" : "IPv4"} ${port}`);
        return server.connection(ipAddress, port);
    });
    return { client, server, dials, connecting: client.connect().catch((error: Error) => error.message) };
}

test("during an outage the client goes through every address, with growing pauses", async () => {
    const { client, dials } = started();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(dials).toEqual([
        "0 IPv4 443",
        "1 IPv4 443",
        "4 IPv4 80",
        "8 IPv4 80",
        "12 IPv4 5222",
        "20 IPv4 5222",
        "36 IPv6 443",
        "37 IPv6 80",
        "40 IPv6 5222",
        "44 IPv4 443",
    ]);
    await client.destroy();
});

test("a request that waits brings the client back sooner", async () => {
    const { client, dials } = started();
    await vi.advanceTimersByTimeAsync(20_000);
    const before = dials.length;
    client.invoke(new Api.help.GetNearestDc()).catch(() => {});
    client._sender!.send(new Api.help.GetNearestDc()).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(dials.slice(before).map((dial) => dial.split(" ")[0])).toEqual(["20", "20", "20", "20"]);
    await client.destroy();
});

test("a client with few attempts has as much patience with silent addresses as with one", async () => {
    const { client, server, connecting } = started({ connectionRetries: 2 });
    server.accept = () => new Promise(() => {});
    await vi.advanceTimersByTimeAsync(29_000);
    expect(await Promise.race([connecting, "waiting"])).toBe("waiting");
    await vi.advanceTimersByTimeAsync(3000);
    expect(await connecting).toContain("timed out after 10s");
    await client.destroy();
});

test("an address that only the program knows is used again as soon as its connection is lost", async () => {
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetConfig ? config([{ id: 2, ip: "149.154.167.51" }]) : undefined);
    const client = clientOf(server);
    client._log.setLevel("none" as never);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    for (let cut = 0; cut < 3; cut++) {
        server.drop();
        await vi.advanceTimersByTimeAsync(2000);
        expect(client.connected).toBe(true);
    }
    expect(server.dialed).toEqual(Array(4).fill("10.0.0.1:8443"));
    await client.destroy();
});

test("a lost connection is replaced by one to another address that has answered", async () => {
    const { client, server, connecting } = started();
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(2000);
    await connecting;
    server.drop();
    await vi.advanceTimersByTimeAsync(100);
    const [first, second] = server.dialed;
    expect([first, second !== first, server.checked.filter((address) => address === second).length]).toEqual(["149.154.167.51:443", true, 2]);
    expect(client.connected).toBe(true);
    await client.destroy();
});

test("an address that was being checked when the client stopped is used again", async () => {
    const { client, server } = started();
    let isBack = false;
    server.accept = (address) => (isBack && address === "149.154.167.51:443" ? undefined : refuse());
    await vi.advanceTimersByTimeAsync(5000);
    isBack = server.isSilent = true;
    while (!server.checked.length) await vi.advanceTimersByTimeAsync(500);
    await client.disconnect();
    server.isSilent = false;
    client.connect().catch(() => {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect(client.connected).toBe(true);
    await client.destroy();
});
