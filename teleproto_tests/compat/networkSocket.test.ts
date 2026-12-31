import net from "node:net";
import { expect, test, vi } from "vitest";
import { TelegramClient } from "../../teleproto";
import { LegacySocketTransport } from "../../teleproto/compat/LegacySocketTransport";
import { PromisedNetSockets } from "../../teleproto/compat/extensions/PromisedNetSockets";
import { PromisedWebSockets } from "../../teleproto/compat/extensions/PromisedWebSockets";
import type { SocketInterface } from "../../teleproto/compat/extensions/SocketInterface";
import { Logger } from "../../teleproto/extensions/Logger";
import { ConnectionTCPAbridged, ConnectionTCPObfuscated } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { listen } from "../network/transport/localProxy";

const MTPROXY = { MTProxy: true as const, ip: "10.0.0.1", port: 443, secret: `dd${"00".repeat(16)}` };
const SOCKS = { socksType: 5 as const, ip: "10.0.0.1", port: 1080 };

class OwnSocket implements SocketInterface {
    static made: unknown[][] = [];

    constructor(...args: unknown[]) {
        OwnSocket.made.push(args);
    }

    async connect() {}
    async close() {}
    async read() {
        return Buffer.alloc(0);
    }
    readExactly = this.read;
    readAll = this.read;
    write() {}
}

test("a socket class of a program is made with its proxy and the keep-alive interval", () => {
    OwnSocket.made = [];
    const route = new LegacySocketTransport(OwnSocket, SOCKS).resolve();
    expect(new route.socket(60_000)).toBeInstanceOf(OwnSocket);
    expect(OwnSocket.made).toEqual([[SOCKS, 60_000]]);
    expect(route).toMatchObject({ connection: ConnectionTCPObfuscated, proxied: true, tunnel: true, webSocket: false });
    expect(new LegacySocketTransport(OwnSocket).resolve(ConnectionTCPAbridged)).toMatchObject({ connection: ConnectionTCPAbridged, proxied: false, tunnel: false });
});

test("an MTProto proxy picks its own framing over such a socket too", () => {
    const transport = new LegacySocketTransport(OwnSocket, MTPROXY);
    const route = transport.resolve();
    const connection = new route.connection({ ip: "149.154.167.51", port: 80, dcId: 2, loggers: new Logger(), socket: route.socket });
    expect([connection.ip, connection.port, connection.usesRandomPadding, route.clientProxy]).toEqual(["10.0.0.1", 443, true, { address: "10.0.0.1", port: 443 }]);
    expect(() => transport.resolve(ConnectionTCPAbridged)).toThrow("remove the connection option");
    expect(() => new LegacySocketTransport(OwnSocket, { WEB: true, server: "relay.example.com", secret: "" })).toThrow("remove networkSocket");
});

test("the client takes the option networkSocket as before", () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", { networkSocket: PromisedWebSockets, baseLogger: Object.assign(new Logger(), { log: vi.fn() }) });
    expect([client.networkSocket, client._transport.webSocket]).toEqual([PromisedWebSockets, true]);
    expect(() => new PromisedWebSockets(SOCKS)).toThrow("not supported over the WebSocket transport");
});

test("the sockets from before read all that has come", async () => {
    const { host, port } = await listen((peer) => peer.write("hello"));
    const socket = new PromisedNetSockets();
    await socket.connect(port, host);
    await vi.waitFor(() => expect(socket.unreadBytes).toBe(5));
    expect(String(await socket.readAll())).toBe("hello");
    expect([String(socket), socket instanceof PromisedNetSockets, net.isIP(host)]).toEqual(["PromisedNetSockets", true, 4]);
    await socket.close();
});
