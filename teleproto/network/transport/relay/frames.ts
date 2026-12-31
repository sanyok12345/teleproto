import { Buffer } from "../../../platform";

export const FRAME_HEAD = 8;
const MAX_PAYLOAD = 1024 * 1024;

export enum FrameType { Open = 1, Data, Close, Window, Ping, Pong, Hello = 16, Welcome, Bye = 31 }

export interface Frame {
    readonly type: FrameType;
    readonly id: number;
    readonly payload: Buffer;
}

export function writeFrame(type: FrameType, id: number, payload: Uint8Array = Buffer.alloc(0)): Buffer {
    const frame = Buffer.allocUnsafe(FRAME_HEAD + payload.length);
    frame[0] = type;
    frame.writeUIntBE(id, 1, 3);
    frame.writeUInt32BE(payload.length, 4);
    frame.set(payload, FRAME_HEAD);
    return frame;
}

export function readFrames(batch: Buffer): Frame[] {
    if (!batch.length) throw new Error("Invalid WEB proxy batch size");
    const frames: Frame[] = [];
    for (let start = 0; start < batch.length; ) {
        const body = start + FRAME_HEAD;
        if (body > batch.length) throw new Error("Invalid WEB proxy frame batch");
        const size = batch.readUInt32BE(start + 4);
        const end = body + size;
        if (size > MAX_PAYLOAD || end > batch.length) throw new Error("Invalid WEB proxy frame length");
        frames.push({ type: batch[start], id: batch.readUIntBE(start + 1, 3), payload: batch.subarray(body, end) });
        start = end;
    }
    return frames;
}
