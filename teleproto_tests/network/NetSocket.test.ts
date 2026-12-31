import { afterEach, expect, test, vi } from "vitest";
import net, { type AddressInfo, type Server } from "node:net";
import { PassThrough } from "node:stream";
import { HttpProxyTransport, SocksTransport, TcpTransport, Transport } from "../../teleproto/network";
import type { TransportStream } from "../../teleproto/network/transport";

const servers: Server[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    for (const server of servers.splice(0)) server.close();
});

async function silentProxy() {
    const events: string[] = [];
    const server = net.createServer((socket) => {
        events.push("open");
        socket.on("error", () => {});
        socket.resume();
        socket.on("close", () => events.push("closed"));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { events, options: { host: "127.0.0.1", port, timeout: 60 } };
}

test.each([
    ["SOCKS", (options: object) => new SocksTransport({ ...options, version: 5 } as never)],
    ["HTTP", (options: object) => new HttpProxyTransport(options as never)],
])("closing a socket ends the handshake with a %s proxy", async (_name, create) => {
    const { events, options } = await silentProxy();
    const socket = new (create(options).resolve().socket)();
    const connecting = socket.connect(443, "149.154.167.51").catch(() => "ended");
    await vi.waitFor(() => expect(events).toEqual(["open"]));
    await socket.close();
    expect(await connecting).toBe("ended");
    await vi.waitFor(() => expect(events).toEqual(["open", "closed"]));
});

test("closing a socket that is being connected ends the attempt", async () => {
    vi.spyOn(net.Socket.prototype, "connect").mockReturnThis();
    const socket = new (new TcpTransport().resolve().socket)();
    const connecting = expect(socket.connect(443, "149.154.167.51")).rejects.toThrow("NetSocket was closed");
    await undefined;
    await socket.close();
    await connecting;
});

test("a stream that opens after its socket was closed is destroyed", async () => {
    const stream = new net.Socket();
    let open!: (stream: TransportStream) => void;
    class LateTransport extends Transport {
        connect() {
            return new Promise<TransportStream>((resolve) => (open = resolve));
        }
    }
    const socket = new (new LateTransport().resolve().socket)();
    const connecting = expect(socket.connect(443, "149.154.167.51")).rejects.toThrow("NetSocket was closed");
    await socket.close();
    open(stream);
    await connecting;
    expect(stream.destroyed).toBe(true);
});

test("a proxy may answer with any status that means success", async () => {
    const dial = async (status: string) => {
        const server = net.createServer((socket) => void socket.on("error", () => {}).once("data", () => socket.write(`HTTP/1.1 ${status}\r\n\r\n`)));
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address() as AddressInfo;
        const socket = new (new HttpProxyTransport({ host: "127.0.0.1", port }).resolve().socket)();
        const outcome = await socket.connect(443, "149.154.167.51").then(() => "connected", ({ message }) => message);
        await socket.close();
        return outcome;
    };
    expect([await dial("200 OK"), await dial("201 Created")]).toEqual(["connected", "connected"]);
    expect(await dial("302 Found")).toContain("refused CONNECT");
});

test("a socket tells when its last byte came, on both clocks, and that the other side has closed it", async () => {
    const stream = new PassThrough();
    class OwnTransport extends Transport {
        async connect() {
            return stream;
        }
    }
    const socket = new (new OwnTransport().resolve().socket)();
    await socket.connect(443, "149.154.167.51");
    expect([socket.bytesAt, socket.lastDataAt, socket.isClosed]).toEqual([-Infinity, 0, false]);
    const [now, date] = [performance.now(), Date.now()];
    stream.write("x");
    await socket.read(1);
    expect(socket.bytesAt! - now).toBeGreaterThanOrEqual(0);
    expect(socket.lastDataAt! - date).toBeGreaterThanOrEqual(0);
    stream.destroy();
    await expect(socket.read(1)).rejects.toThrow();
    expect(socket.isClosed).toBe(true);
});
