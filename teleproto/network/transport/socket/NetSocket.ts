import { Buffer, net, timers } from "../../../platform";
import { ByteStream, SocketClosedError } from "./ByteStream";
import type { SocketInterface, TransportStream } from "./types";

export interface Tunnel {
    socket: TransportStream;
    head?: Buffer;
}

type EndingStream = TransportStream & { on(event: "end", listener: () => void): unknown };

export class NetSocket implements SocketInterface {
    private socket?: TransportStream;
    private stream = new ByteStream();
    private attempt?: AbortController;
    private isGathering = false;

    constructor(private readonly keepAliveInterval?: number) {
        this.stream.end();
    }

    get lastDataAt() {
        return this.stream.lastDataAt;
    }

    get bytesAt() {
        return this.stream.bytesAt;
    }

    get unreadBytes() {
        return this.stream.unreadBytes;
    }

    get isClosed() {
        return this.stream.closed;
    }

    protected async openTunnel(_port: number, _ip: string, _signal?: AbortSignal): Promise<Tunnel | undefined> {
        return undefined;
    }

    async connect(port: number, ip: string) {
        const stream = (this.stream = new ByteStream());
        const { signal } = (this.attempt = new AbortController());
        try {
            const tunnel = await Promise.resolve().then(() => this.openTunnel(port, ip, signal));
            const { socket, head } = tunnel ?? { socket: await net.connect({ host: ip, port, signal }) };
            if (signal.aborted || socket.destroyed) {
                socket.on("error", () => {});
                socket.destroy();
                throw signal.reason ?? new SocketClosedError("NetSocket was closed");
            }
            if (head?.length) stream.push(head);
            this.attach(socket, stream);
        } catch (error) {
            stream.end(error as Error);
            throw error;
        }
    }

    private attach(socket: TransportStream, stream: ByteStream) {
        this.socket = socket;
        socket.on("data", (chunk) => stream.push(chunk));
        socket.on("error", (error) => stream.end(error));
        socket.on("close", () => stream.end());
        (socket as EndingStream).on("end", () => stream.end());
        socket.setNoDelay?.(true);
        const { keepAliveInterval: interval } = this;
        socket.setKeepAlive?.(interval === undefined || interval > 0, Math.max(0, interval ?? 0));
    }

    read(n: number) {
        return this.stream.read(n);
    }

    readExactly(n: number) {
        return this.stream.readExactly(n);
    }

    write(data: Buffer) {
        if (this.stream.closed || !this.socket) throw new SocketClosedError("NetSocket was closed");
        this.gatherWrites();
        this.socket.write(data);
    }

    private gatherWrites() {
        if (this.isGathering) return;
        this.isGathering = true;
        this.socket?.cork?.();
        timers.afterThisTick(() => this.releaseWrites());
    }

    private releaseWrites() {
        if (!this.isGathering) return;
        this.isGathering = false;
        this.socket?.uncork?.();
    }

    async close() {
        this.releaseWrites();
        const socket = this.socket;
        this.socket = undefined;
        this.stream.end();
        this.attempt?.abort(new SocketClosedError("NetSocket was closed"));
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
