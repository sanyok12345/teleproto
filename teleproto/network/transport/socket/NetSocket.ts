import { Buffer, net } from "../../../platform";
import { ByteStream, SocketClosedError } from "./ByteStream";
import type { SocketInterface, TransportStream } from "./types";

const DEFAULT_KEEP_ALIVE_INTERVAL = 30_000;

export interface Tunnel {
    socket: TransportStream;
    head?: Buffer;
}

export class NetSocket implements SocketInterface {
    private socket?: TransportStream;
    private stream = new ByteStream();
    private tunnelAttempt?: AbortController;
    private readonly keepAliveInterval: number;

    constructor(keepAliveInterval?: number) {
        this.keepAliveInterval = keepAliveInterval ?? DEFAULT_KEEP_ALIVE_INTERVAL;
        this.stream.end();
    }

    get lastDataAt() {
        return this.stream.lastDataAt;
    }

    get bytesAt() {
        return this.stream.bytesAt;
    }

    get isClosed() {
        return this.stream.closed;
    }

    protected async openTunnel(_port: number, _ip: string, _signal?: AbortSignal): Promise<Tunnel | undefined> {
        return undefined;
    }

    async connect(port: number, ip: string) {
        const stream = (this.stream = new ByteStream());
        const { signal } = (this.tunnelAttempt = new AbortController());
        const tunnel = await this.openTunnel(port, ip, signal);
        if (stream.closed) {
            tunnel?.socket.destroy();
            throw new SocketClosedError("NetSocket was closed");
        }
        const direct = tunnel ? undefined : net.createSocket();
        const socket: TransportStream = tunnel?.socket ?? direct!;
        this.socket = socket;
        if (tunnel?.head?.length) stream.push(tunnel.head);
        socket.on("data", (chunk: Buffer) => stream.push(chunk));
        socket.on("close", () => stream.end());
        await new Promise<void>((resolve, reject) => {
            const fail = (error: Error) => {
                stream.end(error);
                reject(error);
            };
            socket.once("error", fail);
            socket.once("close", () => reject(new SocketClosedError("NetSocket was closed")));
            const ready = () => {
                socket.off("error", fail);
                socket.on("error", (error) => stream.end(error));
                socket.setNoDelay?.(true);
                socket.setKeepAlive?.(this.keepAliveInterval > 0, Math.max(0, this.keepAliveInterval));
                resolve();
            };
            if (direct) direct.connect(port, ip, ready);
            else ready();
        });
    }

    read(n: number) {
        return this.stream.read(n);
    }

    readExactly(n: number) {
        return this.stream.readExactly(n);
    }

    write(data: Buffer) {
        if (this.stream.closed || !this.socket) throw new SocketClosedError("NetSocket was closed");
        this.socket.write(data);
    }

    async close() {
        const socket = this.socket;
        this.socket = undefined;
        this.stream.end();
        this.tunnelAttempt?.abort();
        if (!socket || socket.destroyed) return;
        const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
        socket.destroy();
        socket.unref?.();
        await closed;
    }

    toString() {
        return "NetSocket";
    }
}
