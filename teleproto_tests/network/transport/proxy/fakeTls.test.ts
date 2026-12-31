import { createHmac } from "node:crypto";
import os from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { Logger } from "../../../../teleproto/extensions/Logger";
import { MTProxyTransport, type SocketInterface } from "../../../../teleproto/network";
import { ByteStream } from "../../../../teleproto/network/transport/socket/ByteStream";
import { lastBytesAt } from "../../../../teleproto/network/transport/socket/types";

const KEY = Buffer.alloc(16, 7);
const secret = `ee${KEY.toString("hex")}${Buffer.from("example.com").toString("hex")}`;
const HELLO_RANDOM = 11;

afterEach(() => void vi.restoreAllMocks());

const u16 = (value: number) => Buffer.from([value >> 8, value & 255]);
const record = (type: number, body: Buffer) => Buffer.concat([Buffer.from([type, 3, 3]), u16(body.length), body]);
const hmac = (...parts: Buffer[]) => createHmac("sha256", KEY).update(Buffer.concat(parts)).digest();

function answerTo(hello: Buffer): Buffer {
    const answer = Buffer.concat([record(0x16, Buffer.alloc(100)), record(0x14, Buffer.from([1])), record(0x17, Buffer.alloc(50))]);
    hmac(hello.subarray(HELLO_RANDOM, HELLO_RANDOM + 32), answer).copy(answer, HELLO_RANDOM);
    return answer;
}

function dial({ answer = answerTo, serverTime = () => 0 }: { answer?: (hello: Buffer) => Buffer; serverTime?: () => number } = {}) {
    const stream = new ByteStream();
    const written: Buffer[] = [];
    class ProxySocket implements SocketInterface {
        get unreadBytes() {
            return stream.unreadBytes;
        }
        get bytesAt() {
            return stream.bytesAt;
        }
        get isClosed() {
            return stream.closed;
        }
        async connect() {}
        async close() {
            stream.end();
        }
        read = (count: number) => stream.read(count);
        readExactly = (count: number) => stream.readExactly(count);
        write(data: Buffer) {
            written.push(data);
            if (written.length === 1) stream.push(answer(data));
        }
    }
    const { connection: ProxyConnection } = new MTProxyTransport({ host: "10.0.0.1", port: 443, secret }).resolve();
    const params = { ip: "10.0.0.1", port: 443, dcId: 2, loggers: new Logger(), socket: ProxySocket, serverTime };
    return { connection: new ProxyConnection(params), stream, written };
}

function extensionsOf(hello: Buffer): string[] {
    let offset = 44 + 32;
    offset += 2 + hello.readUInt16BE(offset) + 2 + 2;
    const types: string[] = [];
    while (offset < hello.length) {
        const isGrease = hello[offset] === hello[offset + 1] && (hello[offset] & 15) === 10;
        types.push(isGrease ? "grease" : hello.subarray(offset, offset + 2).toString("hex"));
        offset += 4 + hello.readUInt16BE(offset + 2);
    }
    return types;
}

const ON_DARWIN = "0000 0017 ff01 000a 000b 0010 0005 000d 0012 0033 002d 002b 001b".split(" ");
const ELSEWHERE = "0000 0005 000a 000b 000d 0010 0012 0017 001b 0023 002b 002d 0033 44cd fe0d ff01".split(" ");

test.each([
    ["darwin", ON_DARWIN, [1517, 1520, 1531, 1534], true],
    ["linux", ELSEWHERE, [1727, 1759, 1791, 1823], false],
] as const)("the hello looks like that of a browser on %s and keeps its size", async (platform, types, sizes, isOrdered) => {
    vi.spyOn(os, "platform").mockReturnValue(platform);
    const hellos: Buffer[] = [];
    for (let i = 0; i < 10; i++) {
        const { connection, written } = dial();
        await connection.connect();
        hellos.push(written[0]);
    }
    expect(sizes).toContain(hellos[0].length);
    for (const hello of hellos) {
        const [first, ...rest] = extensionsOf(hello);
        expect([first, rest.pop(), hello.length, hello.readUInt16BE(3)]).toEqual(["grease", "grease", hellos[0].length, hello.length - 5]);
        expect(isOrdered ? rest : rest.sort()).toEqual(types);
        expect(hello.includes("example.com")).toBe(true);
    }
    expect(new Set(hellos.map((hello) => extensionsOf(hello).join())).size === 1).toBe(isOrdered);
});

test("the hello is signed and carries the time of the server", async () => {
    const { connection, written } = dial({ serverTime: () => 1700000000.9 });
    await connection.connect();
    const [hello] = written;
    const random = Buffer.from(hello.subarray(HELLO_RANDOM, HELLO_RANDOM + 32));
    const signature = hmac(hello.fill(0, HELLO_RANDOM, HELLO_RANDOM + 32));
    expect(random.subarray(0, 28)).toEqual(signature.subarray(0, 28));
    expect(random.readInt32LE(28) ^ signature.readInt32LE(28)).toBe(1700000000);
});

function wronglySigned(hello: Buffer): Buffer {
    const answer = answerTo(hello);
    answer[HELLO_RANDOM] ^= 1;
    return answer;
}

test.each([
    ["is signed with another key", wronglySigned, "hash mismatch"],
    ["is not one of TLS", () => Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n"), "first part of response"],
    ["is followed by more", (hello: Buffer) => Buffer.concat([answerTo(hello), record(0x17, Buffer.alloc(1))]), "too much data"],
])("a proxy whose answer %s gets no packet", async (_name, answer, message) => {
    const { connection, written } = dial({ answer });
    await expect(connection.connect()).rejects.toThrow(message);
    expect(written).toHaveLength(1);
});

test("packets travel in records, the first of them with the header of the connection", async () => {
    const { connection, written } = dial();
    await connection.connect();
    expect(written).toHaveLength(1);
    await connection.send(Buffer.alloc(6000));
    await connection.send(Buffer.alloc(40));
    const bodies = [];
    for (let data = Buffer.concat(written.slice(1)); data.length; ) {
        const length = data.readUInt16BE(3);
        bodies.push([data.subarray(0, 3).toString("hex"), length]);
        data = data.subarray(5 + length);
    }
    expect(written).toHaveLength(3);
    expect(bodies.slice(0, 3)).toEqual([["140303", 1], ["170303", 2878], ["170303", 2878]]);
    expect(bodies).toHaveLength(5);
});

test("after an unreadable record only the end of the connection counts", async () => {
    const { connection, stream } = dial();
    await connection.connect();
    const received = connection.recv();
    received.catch(() => {});
    stream.push(Buffer.concat([record(0x15, Buffer.from([2, 40])), record(0x17, Buffer.alloc(100))]));
    expect(await Promise.race([received, new Promise((resolve) => setTimeout(resolve, 10, "silence"))])).toBe("silence");
    expect(stream.unreadBytes).toBe(0);
    stream.end();
    await expect(received).rejects.toThrow("closed");
});

test("every byte of the proxy is a sign of life", async () => {
    const { connection, stream } = dial();
    await connection.connect();
    const before = performance.now();
    stream.push(Buffer.from([0x17]));
    expect(lastBytesAt(connection.socket)).toBeGreaterThanOrEqual(before);
});

test("the end of the proxy is the end of the connection", async () => {
    const { connection, stream } = dial();
    await connection.connect();
    expect(connection.isConnected()).toBe(true);
    stream.end();
    expect(connection.isConnected()).toBe(false);
});
