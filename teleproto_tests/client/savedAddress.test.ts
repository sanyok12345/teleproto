import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api, type TelegramClient } from "../../teleproto";
import { MTProxyTransport, WebSocketTransport } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { after } from "../network/dc/telegram";
import { FakeServer, clientOf, config, knownKey } from "../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const BUILT_IN = /^(149\.154\.167\.51|95\.161\.76\.100):/;
const refuse = () => {
    throw new Error("ECONNREFUSED");
};

function serverThat(refuses: (address: string) => boolean = () => false, dcOptions = config()) {
    const server = new FakeServer();
    server.answer = (request) => (request instanceof Api.help.GetConfig ? dcOptions : undefined);
    server.accept = (address) => void (refuses(address) && refuse());
    return server;
}

function quietClient(...options: Parameters<typeof clientOf>) {
    const client = clientOf(...options);
    client._log.setLevel("none" as never);
    return client;
}

const savedAddress = ({ session }: TelegramClient) => `${session.serverAddress}:${session.port}`;
const usedAddress = ({ _sender }: TelegramClient) => `${_sender!.connection!.ip}:${_sender!.connection!.port}`;

test("an address is saved once a connection to it is up", async () => {
    const server = serverThat(() => true);
    const client = quietClient(server);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([savedAddress(client), new Set(server.dialed).size]).toEqual(["10.0.0.1:8443", server.dialed.length]);
    server.accept = () => {};
    await after(20_000, connecting);
    expect(savedAddress(client)).toBe(server.dialed.at(-1));
    await client.destroy();
});

test("the session follows the client to another address, and only once that has answered", async () => {
    const server = serverThat();
    const client = quietClient(server);
    await after(100, client.connect());
    expect(savedAddress(client)).toBe("10.0.0.1:8443");
    server.accept = (address) => void (address === "10.0.0.1:8443" && refuse());
    const silence = vi.spyOn(server, "push").mockReturnValue();
    server.drop();
    await vi.advanceTimersByTimeAsync(3000);
    expect([client.connected, savedAddress(client)]).toEqual([true, "10.0.0.1:8443"]);
    silence.mockRestore();
    server.drop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([savedAddress(client), savedAddress(client)]).toEqual([usedAddress(client), expect.stringMatching(BUILT_IN)]);
    await client.destroy();
});

test("a session that is stored only by save() gets the working address", async () => {
    const client = quietClient(serverThat((address) => address === "10.0.0.1:8443"));
    const stored: string[] = [];
    vi.spyOn(client.session, "save").mockImplementation((async () => void stored.push(savedAddress(client))) as never);
    await after(2000, client.connect());
    expect([stored.at(-1), stored.at(-1)]).toEqual([usedAddress(client), expect.stringMatching(BUILT_IN)]);
    await client.destroy();
});

test("the address of a proxy is not saved as the address of the data center", async () => {
    const server = serverThat();
    const client = quietClient(server, { transport: new MTProxyTransport({ host: "proxy.example.org", port: 8888, secret: "00".repeat(16) }) });
    vi.mocked(client._createConnection).mockImplementation(() => server.connection("proxy.example.org", 8888));
    await after(100, client.connect());
    expect([usedAddress(client), savedAddress(client)]).toEqual(["proxy.example.org:8888", "10.0.0.1:8443"]);
    await client.destroy();
});

test.each([
    ["dials another address", (server: FakeServer) => server.connection("relay.example.org", 8888)],
    ["does not say what it dials", (server: FakeServer) => Object.assign(server.connection(), { ip: undefined, port: undefined })],
])("the session keeps the address of the data center when a connection of the program %s", async (_what, connectionTo) => {
    const server = serverThat();
    const client = quietClient(server);
    vi.mocked(client._createConnection).mockImplementation(() => connectionTo(server));
    expect([await after(100, client.connect()), savedAddress(client)]).toEqual([true, "10.0.0.1:8443"]);
    await client.destroy();
});

test("an address that needs a secret is not saved, because a session has no place for the secret", async () => {
    for (const [secret, saved] of [[Buffer.alloc(16), "10.0.0.1:8443"], [undefined, "10.0.0.7:443"]] as const) {
        const settings = config([{ id: 2, ip: "10.0.0.7" }]);
        Object.assign(settings.dcOptions[0], { secret });
        const server = serverThat(undefined, settings);
        const client = quietClient(server);
        await after(100, client.connect());
        server.accept = (address) => void (address !== "10.0.0.7:443" && refuse());
        server.drop();
        await vi.advanceTimersByTimeAsync(10_000);
        expect([usedAddress(client), savedAddress(client)]).toEqual(["10.0.0.7:443", saved]);
        await client.destroy();
    }
});

test("an address that cannot be saved does not stop the connection", async () => {
    const client = quietClient(serverThat((address) => address === "10.0.0.1:8443"));
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    vi.spyOn(client.session, "setDC").mockImplementation(() => {
        throw new Error("EROFS");
    });
    expect(await after(2000, client.connect())).toBe(true);
    expect(warn.mock.calls.flat().filter((text) => String(text).includes("EROFS"))).toHaveLength(1);
    await client.destroy();
});

test.each([0, 1, 5])("the last of %i repeated attempts goes to the saved address", async (connectionRetries) => {
    const server = serverThat(() => true);
    const client = quietClient(server, { connectionRetries });
    await expect(after(60_000, client.connect())).rejects.toThrow("ECONNREFUSED");
    expect([server.dialed[0], server.dialed.at(-1)]).toEqual(["10.0.0.1:8443", "10.0.0.1:8443"]);
    await client.destroy();
});

test("a saved session goes on with the kind of address it has, whatever useIPV6 says", async () => {
    for (const [address, useIPV6] of [["149.154.167.51", true], ["2001:67c:4e8:f002::a", false]] as const) {
        const client = quietClient(new FakeServer(), { useIPV6 });
        client.session.setDC(2, address, 443);
        await client._initSession();
        expect(client._addresses.resolve(4).ipAddress.includes(":")).toBe(address.includes(":"));
    }
});

test("a new session starts at data center 2, at an address of the chosen servers and kind", async () => {
    for (const [options, start] of [[{}, BUILT_IN], [{ testServers: true }, /^149\.154\.167\.40:443$/], [{ useIPV6: true }, /^2001:067c:.*:000a:443$/]] as const) {
        const session = new MemorySession();
        const client = quietClient(new FakeServer(), options, session);
        session.delete();
        await client._initSession();
        expect([session.dcId, savedAddress(client), session.testServers]).toEqual([2, expect.stringMatching(start), "testServers" in options]);
    }
});

test("a session moves between addresses for TCP and hosts for WebSocket with the transport of the client", async () => {
    const transport = new WebSocketTransport();
    for (const [address, options, expected] of [
        ["149.154.167.91", { transport }, "vesta.web.telegram.org:443"],
        ["vesta.web.telegram.org", { transport }, "vesta.web.telegram.org:443"],
        ["vesta.web.telegram.org", {}, "149.154.167.91:443"],
    ] as const) {
        const client = quietClient(new FakeServer(), options);
        client.session.setDC(4, address, 443);
        client.session.setAuthKey(knownKey(), 4);
        await client._initSession();
        expect([savedAddress(client), client.session.getAuthKey(4)?.equals(knownKey())]).toEqual([expected, true]);
    }
});

test("a session of the other environment is announced", async () => {
    const client = quietClient(new FakeServer(), { testServers: true });
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    client.session.setDC(2, "149.154.167.51", 443);
    await client._initSession();
    expect(warn.mock.calls.flat()).toEqual([expect.stringContaining("testServers mismatch")]);
});
