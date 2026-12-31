import type { Buffer } from "../../../platform";
import { FrameType, readFrames, writeFrame, type Frame } from "./frames";
import type { Lane } from "./Lane";
import type { Lanes } from "./Lanes";
import type { RelaySocket } from "./RelaySocket";
import type { Streams } from "./Streams";

const MAX_PING = 64;

export interface ReaderEvents {
    credit(): void;
    closed(stream: RelaySocket): void;
}

function isWindow({ type, payload }: Frame): boolean {
    return type === FrameType.Window && payload.length === 4 && payload.readUInt32BE() > 0;
}

function isValid(frame: Frame): boolean {
    if (frame.type === FrameType.Data) return frame.payload.length > 0;
    if (frame.type === FrameType.Close) return !frame.payload.length;
    return isWindow(frame);
}

export class RelayReader {
    constructor(
        private readonly streams: Streams,
        private readonly lanes: Lanes,
        private readonly on: ReaderEvents
    ) {}

    read(batch: Buffer, lane: Lane) {
        for (const frame of readFrames(batch)) {
            if (this.lanes.isOnePerStream && frame.id !== lane.id) throw new Error("Cross-lane WEB proxy frame");
            if (frame.id) this.toStream(frame);
            else this.toSession(frame);
        }
    }

    private toSession({ type, payload }: Frame) {
        if (type === FrameType.Bye) throw new Error("WEB proxy relay ended the session");
        if (type !== FrameType.Ping) throw new Error("Invalid WEB proxy session frame");
        if (payload.length > MAX_PING) throw new Error("Oversized WEB proxy ping");
        this.lanes.common.add(writeFrame(FrameType.Pong, 0, payload));
    }

    private toStream(frame: Frame) {
        const { type, id, payload } = frame;
        if (!isValid(frame)) throw new Error("Invalid WEB proxy stream frame");
        if (this.streams.wasClosed(id)) return;
        const stream = this.streams.get(id);
        if (!stream?.isOpen) throw new Error("Unknown WEB proxy stream");
        if (type === FrameType.Data) return stream.receive(payload);
        if (type === FrameType.Close) return this.on.closed(stream);
        stream.allow(payload.readUInt32BE());
        this.on.credit();
    }
}
