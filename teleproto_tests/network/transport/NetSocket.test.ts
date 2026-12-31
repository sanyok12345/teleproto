import net from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { HttpProxyTransport, NetSocket, SocksTransport, TcpTransport, Transport } from "../../../teleproto/network";
import type { TransportStream } from "../../../teleproto/network/transport";
import type { Tunnel } from "../../../teleproto/network/transport/socket/NetSocket";
import { listen } from "./localProxy";

afterEach(() => void vi.restoreAllMocks());

const SERVER = "149.154.167.51";
const tcpSocket = (keepAliveInterval?: number) => new (new TcpTransport().resolve().socket)(keepAliveInterval);

function socketOver(stream: TransportStream | Promise<TransportStream>, keepAliveInterval?: number) {
    class OwnTransport extends Transport {
        async connect() {
            return stream;
        }
    }
    return new (new OwnTransport().resolve().socket)(keepAliveInterval);
}

function recorder() {
    const left: string[] = [];
    const writev = (parts: { chunk: Buffer }[], done: () => void) => {
        left.push(parts.map(({ chunk }) => String(chunk)).join("+"));
        done();
    };
    return { left, stream: new Duplex({ read() {}, writev }) };
}

test.each([
    ["SOCKS", (options: { host: string; port: number }) => new SocksTransport({ ...options, version: 5 })],
    ["HTTP", (options: { host: string; port: number }) => new HttpProxyTransport(options)],
])("closing a socket ends the handshake with a %s proxy", async (_name, create) => {
    const events: string[] = [];
    const address = await listen((socket) => {
        events.push("open");
        socket.resume().on("close", () => events.push("closed"));
    });
    const socket = new (create(address).resolve().socket)();
    const connecting = expect(socket.connect(443, SERVER)).rejects.toThrow("NetSocket was closed");
    await vi.waitFor(() => expect(events).toEqual(["open"]));
    await socket.close();
    await connecting;
    await vi.waitFor(() => expect(events).toEqual(["open", "closed"]));
});

test("closing a socket that is being connected ends the attempt", async () => {
    vi.spyOn(net.Socket.prototype, "connect").mockReturnThis();
    const socket = tcpSocket();
    const connecting = expect(socket.connect(443, SERVER)).rejects.toThrow("NetSocket was closed");
    await undefined;
    await socket.close();
    await connecting;
});

test("a stream that opens after its socket was closed is destroyed", async () => {
    const stream = new net.Socket();
    let open!: (stream: TransportStream) => void;
    const socket = socketOver(new Promise((resolve) => (open = resolve)));
    const connecting = expect(socket.connect(443, SERVER)).rejects.toThrow("NetSocket was closed");
    await socket.close();
    open(stream);
    await connecting;
    expect(stream.destroyed).toBe(true);
});

test("a stream that is over before it is handed over makes no connection", async () => {
    const stream = new PassThrough().destroy();
    await expect(socketOver(stream).connect(443, SERVER)).rejects.toThrow("NetSocket was closed");
});

test("a stream that fails at once ends the attempt and not the program, also when a timer has begun it", async () => {
    const crashed = vi.fn();
    process.once("uncaughtException", crashed);
    const isFailing = () => net.connect({ host: "127.0.0.1", port: 443, localAddress: "203.0.113.7" });
    const isOver = () => new net.Socket().destroy(new Error("over"));
    for (const open of [isFailing, isOver]) {
        class OwnTransport extends Transport {
            async connect() {
                return open();
            }
        }
        const socket = new (new OwnTransport().resolve().socket)();
        const attempt = new Promise((resolve) => setTimeout(() => resolve(socket.connect(443, SERVER).then(() => socket.read(1))), 0));
        await expect(attempt).rejects.toThrow(/EADDRNOTAVAIL|closed|over/);
        await new Promise((resolve) => setImmediate(resolve));
    }
    process.off("uncaughtException", crashed);
    expect(crashed).not.toHaveBeenCalled();
});

test("a read that waits for a connection ends when there will be none", async () => {
    const socket = tcpSocket();
    const connecting = expect(socket.connect(1, "127.0.0.1")).rejects.toThrow("ECONNREFUSED");
    await expect(socket.read(1)).rejects.toThrow("ECONNREFUSED");
    await connecting;
});

test("one socket can connect again and again", async () => {
    const { host, port } = await listen((peer) => peer.on("data", (words) => peer.write(words)));
    const socket = tcpSocket();
    for (const words of ["one", "two"]) {
        await socket.connect(port, host);
        socket.write(Buffer.from(words));
        expect(String(await socket.readExactly(3))).toBe(words);
        await socket.close();
        expect(() => socket.write(Buffer.from("late"))).toThrow("NetSocket was closed");
    }
});

test("what is written within one tick leaves together", async () => {
    const { left, stream } = recorder();
    const socket = socketOver(stream);
    await socket.connect(443, SERVER);
    for (const words of [["one", "two", "three"], ["four"]]) {
        for (const word of words) {
            await undefined;
            socket.write(Buffer.from(word));
        }
        await new Promise(setImmediate);
    }
    expect(left).toEqual(["one+two+three", "four"]);
    await socket.close();
});

test("what was written right before the end still leaves", async () => {
    const heard: Buffer[] = [];
    const { host, port } = await listen((peer) => peer.on("data", (words) => heard.push(words)));
    const socket = tcpSocket();
    await socket.connect(port, host);
    socket.write(Buffer.from("last "));
    socket.write(Buffer.from("words"));
    await socket.close();
    await vi.waitFor(() => expect(heard.join("")).toBe("last words"));
});

test("the end of the other side counts at once, whatever is still on its way there", async () => {
    const stuck = new Duplex({ read() {}, write() {} });
    const socket = socketOver(stuck);
    await socket.connect(443, SERVER);
    expect(socket.isClosed).toBe(false);
    socket.write(Buffer.from("never taken"));
    stuck.push(Buffer.from("bye"));
    stuck.push(null);
    expect(String(await socket.readExactly(3))).toBe("bye");
    await expect(socket.readExactly(1)).rejects.toThrow("closed");
    expect(socket.isClosed).toBe(true);
    await socket.close();
});

test.each([
    [undefined, true, 0],
    [60_000, true, 60_000],
    [0, false, 0],
])("keep-alive with an interval of %s", async (interval, isOn, delay) => {
    const stream = Object.assign(new PassThrough(), { setNoDelay: vi.fn(), setKeepAlive: vi.fn() });
    const socket = socketOver(stream, interval);
    await socket.connect(443, SERVER);
    expect([stream.setNoDelay.mock.calls, stream.setKeepAlive.mock.calls]).toEqual([[[true]], [[isOn, delay]]]);
    await socket.close();
});

test("a socket class of a program may bring its own tunnel and bytes that came with it", async () => {
    class OwnSocket extends NetSocket {
        protected async openTunnel(port: number, ip: string): Promise<Tunnel> {
            return { socket: new PassThrough(), head: Buffer.from(`${ip}:${port}`) };
        }
    }
    const socket = new OwnSocket();
    await socket.connect(443, SERVER);
    expect(socket.unreadBytes).toBe(18);
    socket.write(Buffer.from("!"));
    expect(String(await socket.readExactly(19))).toBe(`${SERVER}:443!`);
    await socket.close();
});

test("a socket tells when its last byte came, on both clocks", async () => {
    const stream = new PassThrough();
    const socket = socketOver(stream);
    await socket.connect(443, SERVER);
    expect([socket.bytesAt, socket.lastDataAt]).toEqual([-Infinity, 0]);
    const [now, date] = [performance.now(), Date.now()];
    stream.write("x");
    await socket.read(1);
    expect(socket.bytesAt! - now).toBeGreaterThanOrEqual(0);
    expect(socket.lastDataAt! - date).toBeGreaterThanOrEqual(0);
    await socket.close();
});
