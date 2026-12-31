import { afterEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import type { Connection } from "../../../../teleproto/network/connection";
import { measureRoundTrip } from "../../../../teleproto/network/mtproto/keyExchange/measureRoundTrip";
import { PlainSender } from "../../../../teleproto/network/mtproto/keyExchange/PlainSender";
import { sleep } from "../../../../teleproto/platform/timers";

afterEach(() => void vi.useRealTimers());

test("unencrypted messages have no ID and a random length", async () => {
    const request = new Api.ReqPqMulti({ nonce: 1 as never });
    const sent: Buffer[] = [];
    const connection = { send: async (bytes: Buffer) => void sent.push(bytes), recv: async () => Buffer.concat([Buffer.alloc(20), request.getBytes()]) };
    const sender = new PlainSender(connection as unknown as Connection);
    for (let i = 0; i < 100; i++) await sender.send(request);
    const paddings = new Set<number>();
    for (const bytes of sent) {
        const body = bytes.subarray(20);
        expect([bytes.readBigInt64LE(0), bytes.readBigInt64LE(8), bytes.readInt32LE(16)]).toEqual([0n, 0n, body.length]);
        expect(body.subarray(0, 20)).toEqual(request.getBytes());
        paddings.add(body.length - 20);
    }
    expect([...paddings].every((size) => size % 16 === 12 && size < 256)).toBe(true);
    expect(paddings.size).toBeGreaterThan(8);
});

test("an unencrypted answer is read whatever its header says", async () => {
    const answer = new Api.Pong({ msgId: 1 as never, pingId: 2 as never }).getBytes();
    const packet = Buffer.concat([Buffer.alloc(16), Buffer.from("ffffff7f", "hex"), answer, Buffer.alloc(7)]);
    const sender = (bytes: Buffer) => new PlainSender({ send: async () => {}, recv: async () => bytes } as unknown as Connection);
    expect(await sender(packet).send(new Api.ReqPqMulti({ nonce: 1 as never }))).toBeInstanceOf(Api.Pong);
    packet[0] = 1;
    await expect(sender(packet).send(new Api.ReqPqMulti({ nonce: 1 as never }))).rejects.toThrow("Invalid");
});

test("an answer that cannot be read is no reason to go on with the exchange", async () => {
    const connection = { send: async () => {}, recv: async () => Buffer.concat([Buffer.alloc(20), Buffer.from("78563412", "hex")]) };
    await expect(new PlainSender(connection as unknown as Connection).send(new Api.ReqPqMulti({ nonce: 1 as never }))).rejects.toThrow("Plain answer cannot be read");
});

test("a round trip is measured with the second of two questions, whatever the answers say", async () => {
    vi.useFakeTimers();
    const ids: bigint[] = [];
    const answer = Buffer.concat([Buffer.alloc(20), Buffer.from("78563412", "hex")]);
    const pauses = [60, 20];
    const connection = {
        send: async (bytes: Buffer) => void ids.push(bytes.readBigInt64LE(8)),
        recv: async () => (await sleep(pauses.shift()!), answer),
    };
    const measured = measureRoundTrip(connection as unknown as Connection);
    await vi.advanceTimersByTimeAsync(100);
    expect([ids, await measured]).toEqual([[1n, 1n], 20]);
});
