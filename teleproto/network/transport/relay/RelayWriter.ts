import { Buffer, timers } from "../../../platform";
import { FRAME_HEAD, FrameType, writeFrame } from "./frames";
import type { Lanes } from "./Lanes";
import type { RelaySocket } from "./RelaySocket";
import type { Streams } from "./Streams";

const CHUNK = 64 * 1024;
const WINDOW_BATCH = 256 * 1024;
const WINDOW_DELAY_MS = 20;
const ANSWER_MS = 10_000;

export class RelayWriter {
    private unansweredSince = Infinity;
    private isAwake = false;
    private returning?: ReturnType<typeof setTimeout>;

    constructor(
        private readonly streams: Streams,
        private readonly lanes: Lanes
    ) {}

    answered() {
        this.unansweredSince = Infinity;
    }

    isLeftUnanswered(now: number): boolean {
        return now - this.unansweredSince >= ANSWER_MS;
    }

    wake() {
        if (this.isAwake) return;
        this.isAwake = true;
        timers.immediate(() => {
            this.isAwake = false;
            let sending = this.streams.all();
            while (sending.length) sending = sending.filter((stream) => this.sendChunk(stream));
        });
    }

    returnWindow(stream: RelaySocket) {
        if (stream.unreturned >= WINDOW_BATCH) return this.sendWindow(stream);
        this.returning ??= setTimeout(() => {
            this.returning = undefined;
            for (const each of this.streams.all()) this.sendWindow(each);
        }, WINDOW_DELAY_MS);
    }

    stop() {
        clearTimeout(this.returning);
    }

    private sendChunk(stream: RelaySocket): boolean {
        if (!stream.canSend) return false;
        const lane = this.lanes.of(stream.id);
        if (lane.isFull) return false;
        const data = stream.takeOutgoing(Math.min(CHUNK, lane.batchLimit - FRAME_HEAD));
        if (!stream.isAnswered) this.unansweredSince = Math.min(this.unansweredSince, performance.now());
        lane.add(writeFrame(FrameType.Data, stream.id, data));
        return true;
    }

    private sendWindow(stream: RelaySocket) {
        const bytes = stream.takeUnreturned();
        if (!bytes) return;
        const window = Buffer.allocUnsafe(4);
        window.writeUInt32BE(bytes);
        this.lanes.of(stream.id).add(writeFrame(FrameType.Window, stream.id, window));
    }
}
