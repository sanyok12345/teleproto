import { expect, test, vi } from "vitest";
import { ByteQueue, ByteStream, SocketClosedError } from "../../teleproto/network/transport/socket/ByteStream";
import { WebSocketTransport, type WebSocketLike } from "../../teleproto/network/transport/WebSocketTransport";

test("a fragmented read preserves order across queue compaction and reuse", () => {
    const queue = new ByteQueue();
    const source = Buffer.alloc(4096);
    for (let i = 0; i < source.length; i++) source[i] = i & 255;
    for (let i = 0; i < source.length; i += 7) queue.push(source.subarray(i, i + 7));
    queue.push(Buffer.alloc(0));
    expect(queue.items).toBe(Math.ceil(source.length / 7));
    const chunks = [];
    for (let i = 1; queue.bytes; i++) chunks.push(queue.take(1 + i % 11));
    expect(Buffer.concat(chunks).equals(source)).toBe(true);
    expect(queue.items).toBe(0);
    queue.push(Buffer.from("old"));
    queue.clear();
    queue.push(Buffer.from("new"));
    expect(queue.take(100).toString()).toBe("new");
});

test("concurrent reads complete in call order even if the second fits first", async () => {
    const stream = new ByteStream();
    const first = stream.readExactly(4);
    const second = stream.read(5);
    stream.push(Buffer.from("ab"));
    await Promise.resolve();
    stream.push(Buffer.from("cdef"));
    await expect(first).resolves.toEqual(Buffer.from("abcd"));
    await expect(second).resolves.toEqual(Buffer.from("ef"));
});

test("already buffered bytes are reserved for only one reader", async () => {
    const stream = new ByteStream();
    stream.push(Buffer.from("left"));
    const first = stream.readExactly(4);
    const second = stream.readExactly(4);
    await expect(first).resolves.toEqual(Buffer.from("left"));
    stream.push(Buffer.from("next"));
    await expect(second).resolves.toEqual(Buffer.from("next"));
});

test("close wakes all readers, preserves buffered data and keeps the first error", async () => {
    const stream = new ByteStream();
    const reason = new Error("offline");
    const first = stream.readExactly(5);
    const tail = stream.read(3);
    const last = stream.readExactly(1);
    stream.push(Buffer.from("ok"));
    stream.end(reason);
    stream.end();
    stream.push(Buffer.from("discarded"));
    expect(stream.closed).toBe(true);
    await expect(first).rejects.toBe(reason);
    await expect(tail).resolves.toEqual(Buffer.from("ok"));
    await expect(last).rejects.toBe(reason);
    await expect(stream.read(1)).rejects.toBe(reason);
});

test("zero length reads need no data", async () => {
    const stream = new ByteStream();
    await expect(stream.read(0)).resolves.toHaveLength(0);
    await expect(stream.readExactly(0)).resolves.toHaveLength(0);
});

test.each([-1, 0.5, NaN, Infinity])("rejects invalid read size %s without consuming bytes", async (size) => {
    const stream = new ByteStream();
    stream.push(Buffer.from("ok"));
    await expect(stream.readExactly(size)).rejects.toBeInstanceOf(RangeError);
    await expect(stream.read(size)).rejects.toBeInstanceOf(RangeError);
    await expect(stream.readExactly(2)).resolves.toEqual(Buffer.from("ok"));
});

test("browser WebSocket reads use the frame buffer and reject pending work when closed", async () => {
    const transport = new WebSocketTransport();
    const ws: WebSocketLike = {
        binaryType: "", send: vi.fn(), close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null,
    };
    transport.webSocket = vi.fn(() => ws);
    const socket = new (transport.resolve().socket)();
    const ready = socket.connect(443, "example.test", true);
    expect(transport.webSocket).toHaveBeenCalledWith("wss://example.test:443/apiws_test", "binary");
    expect(ws.binaryType).toBe("arraybuffer");
    ws.onopen?.({} as never);
    await ready;
    const frame = Uint8Array.of(1, 2, 3, 4);
    ws.onmessage?.({ data: frame.buffer } as never);
    const data = await socket.readExactly(4);
    expect(data.buffer).toBe(frame.buffer);
    socket.write(data);
    expect(ws.send).toHaveBeenCalledWith(data);
    const next = socket.readExactly(1);
    ws.onclose?.({} as never);
    await expect(next).rejects.toBeInstanceOf(SocketClosedError);
    expect(() => socket.write(data)).toThrow(SocketClosedError);
    await socket.close();
});
