import { withTimeout } from "../../../extensions/withTimeout";
import { Buffer, timers } from "../../../platform";
import { Lane } from "./Lane";
import type { WebProxyOptions, WebProxyWebSocket } from "./relayOptions";

const DRAIN_MS = 10;

type WebSocketClass = NonNullable<WebProxyOptions["webSocket"]>;

export class WebSocketLane extends Lane {
    private socket?: WebProxyWebSocket;
    private opening?: Promise<void>;
    private isOpen = false;

    start(): Promise<void> {
        return (this.opening ??= this.open());
    }

    close() {
        super.close();
        if (!this.socket) return;
        this.socket.onopen = this.socket.onmessage = this.socket.onclose = null;
        this.socket.onerror = () => {};
        this.socket.close();
    }

    protected get unsentBytes(): number {
        return super.unsentBytes + (this.socket?.bufferedAmount ?? 0);
    }

    protected async send(batch: Buffer) {
        await this.start();
        while (this.socket!.bufferedAmount >= this.batchLimit) await timers.sleep(DRAIN_MS, { signal: this.signal });
        this.socket!.send(batch);
    }

    private async open() {
        const { options, terms: { mode, token } } = this.relay;
        const WebSocket = options.webSocket ?? (globalThis as { WebSocket?: WebSocketClass }).WebSocket;
        if (!WebSocket) throw new Error("WEB proxy websocket profiles require Node.js 22+ or proxy.webSocket");
        const protocol = mode === "websocket-lanes" ? `tproxy-lane-v1.${token}.${this.id}` : `tproxy-v1.${token}`;
        const socket = (this.socket = new WebSocket(`${options.base.replace(/^https:/, "wss:")}api/v1/ws`, protocol));
        socket.binaryType = "arraybuffer";
        await withTimeout(this.opened(socket), options.connectTimeoutMs, "WEB proxy WebSocket timed out", this.signal);
        if (socket.protocol !== protocol) throw new Error("WEB proxy WebSocket handshake rejected");
        this.isOpen = true;
    }

    private opened(socket: WebProxyWebSocket): Promise<void> {
        return new Promise((resolve, reject) => {
            socket.onopen = () => resolve();
            socket.onmessage = ({ data }) => this.receive(data);
            socket.onerror = socket.onclose = () => {
                reject(new Error("WEB proxy WebSocket disconnected"));
                if (this.isOpen) this.relay.laneBroke(this);
            };
        });
    }

    private receive(data: ArrayBuffer | string) {
        try {
            if (!this.isOpen || typeof data === "string") throw new Error("Invalid WEB proxy WebSocket message");
            this.relay.receive(Buffer.from(data), this);
        } catch (error) {
            this.relay.fail(error as Error);
        }
    }
}
