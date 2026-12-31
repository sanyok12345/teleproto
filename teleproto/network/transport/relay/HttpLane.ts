import { timers, type Buffer } from "../../../platform";
import { Lane } from "./Lane";
import type { RelayAnswer } from "./RelayRequests";

const TAKEN = 204;
const NEWS = 200;
const IDLE = 204;
const IDLE_PAUSE_MS = 10;
const MAX_RECEIPT = 64;

export class HttpLane extends Lane {
    private sequence = 0;
    private cursor = 0;
    private isListening = false;

    async start() {
        if (this.isListening) return;
        this.isListening = true;
        this.run(this.listen());
    }

    protected async send(batch: Buffer) {
        const sequence = String(++this.sequence);
        const { status, headers } = await this.request("up", { "X-Up-Seq": sequence }, MAX_RECEIPT, batch);
        if (status !== TAKEN || headers.get("X-Up-Ack") !== sequence) throw new Error("WEB proxy uplink rejected");
        await this.start();
    }

    private async listen() {
        while (!this.isClosed) {
            const answer = await this.request("down", { "X-Down-Cursor": String(this.cursor) });
            if (this.isClosed) return;
            this.take(answer);
            if (answer.headers.get("X-Lane-Closed") === "1") return this.relay.laneEnded(this);
            if (answer.status === IDLE) await timers.sleep(IDLE_PAUSE_MS, { signal: this.signal });
        }
    }

    private take({ status, headers, body }: RelayAnswer) {
        if (status !== NEWS && status !== IDLE) throw new Error("WEB proxy downlink rejected");
        if (status === NEWS) this.cursor++;
        if (headers.get("X-Down-Cursor") !== String(this.cursor)) throw new Error("Invalid WEB proxy downlink cursor");
        if (status === NEWS) this.relay.receive(body, this);
    }

    private request(path: "up" | "down", headers: Record<string, string>, limit?: number, body?: Buffer) {
        const { requests, terms: { mode, token: bearer } } = this.relay;
        const lane = mode === "https-lanes" ? { "X-Lane-ID": String(this.id) } : undefined;
        return requests.send(`api/v1/${path}`, { bearer, body, headers: { ...headers, ...lane }, limit, signal: this.signal });
    }
}
