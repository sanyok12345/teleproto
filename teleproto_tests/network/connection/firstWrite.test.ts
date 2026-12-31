import { expect, test, vi } from "vitest";
import { Logger } from "../../../teleproto/extensions/Logger";
import {
    ConnectionTCPAbridged,
    ConnectionTCPIntermediate,
    ConnectionTCPObfuscated,
    MTProxyTransport,
    NetSocket,
    WebSocketSocket,
    type Connection,
    type SocketFactory,
    type SocketInterface,
} from "../../../teleproto/network";
import { listen } from "../transport/localProxy";

const PACKET = Buffer.alloc(40, 1);
const TAG = 1;
const FRAME = 1;

const proxied = new MTProxyTransport({ host: "10.0.0.1", port: 443, secret: "00".repeat(16) }).resolve().connection;

function connectionOf(ConnectionClass: typeof Connection, socket: SocketFactory, address = { host: "10.0.0.1", port: 443 }) {
    return new ConnectionClass({ ip: address.host, port: address.port, dcId: 2, loggers: new Logger(), socket });
}

function webSocket() {
    const messages: number[] = [];
    class OpenWebSocket {
        set onopen(open: () => void) {
            queueMicrotask(open);
        }
        send = (data: Uint8Array) => void messages.push(data.length);
        close = () => {};
    }
    class Socket extends WebSocketSocket {
        static webSocketImpl = OpenWebSocket as never;
    }
    return { messages, socket: Socket as SocketFactory };
}

function socketOfProgram() {
    const writes: number[] = [];
    class RecordingSocket implements SocketInterface {
        async connect() {}
        async close() {}
        write(data: Buffer) {
            writes.push(data.length);
        }
        read(): Promise<Buffer> {
            return new Promise(() => {});
        }
        readExactly = this.read;
    }
    return { writes, socket: RecordingSocket };
}

const framings: [string, typeof Connection, number, number][] = [
    ["obfuscated", ConnectionTCPObfuscated, 64, 4],
    ["proxied", proxied, 64, 4],
    ["intermediate", ConnectionTCPIntermediate, 4, 4],
    ["abridged", ConnectionTCPAbridged, TAG, FRAME],
];

test.each(framings)("over a WebSocket the first bytes leave together with the first packet (%s)", async (_name, ConnectionClass, opening, frame) => {
    const { messages, socket } = webSocket();
    const connection = connectionOf(ConnectionClass, socket);
    for (let dial = 0; dial < 2; dial++) {
        await connection.connect();
        expect(messages).toEqual([]);
        await connection.send(PACKET);
        await connection.send(PACKET);
        expect(messages.splice(0)).toEqual([opening + frame + PACKET.length, frame + PACKET.length]);
        await connection.disconnect();
    }
});

test("over TCP the first bytes and the first packet arrive as one", async () => {
    const arrived: number[] = [];
    const address = await listen((socket) => socket.on("data", ({ length }) => arrived.push(length)));
    const connection = connectionOf(ConnectionTCPIntermediate, NetSocket, address);
    await connection.connect();
    await connection.send(PACKET);
    await vi.waitFor(() => expect(arrived).toEqual([4 + 4 + PACKET.length]));
    await connection.disconnect();
});

test.each(framings)("a socket of a program gets the first bytes as soon as it is connected (%s)", async (_name, ConnectionClass, opening, frame) => {
    const { writes, socket } = socketOfProgram();
    const connection = connectionOf(ConnectionClass, socket);
    await connection.connect();
    expect(writes).toEqual([opening]);
    await connection.send(PACKET);
    expect(writes).toEqual([opening, frame + PACKET.length]);
});

test("a connection of a program may write its packets and more first bytes by itself", async () => {
    class OwnConnection extends ConnectionTCPAbridged {
        protected async handshake() {
            await super.handshake();
            this.socket.write(Buffer.alloc(7));
        }
        protected write(packet: Buffer) {
            this.socket.write(packet);
        }
    }
    const { messages, socket } = webSocket();
    const { writes, socket: ownSocket } = socketOfProgram();
    for (const each of [socket, ownSocket]) {
        const connection = connectionOf(OwnConnection, each);
        await connection.connect();
        await connection.send(PACKET);
    }
    expect([messages, writes]).toEqual([[TAG + 7, FRAME + PACKET.length], [TAG, 7, FRAME + PACKET.length]]);
});
