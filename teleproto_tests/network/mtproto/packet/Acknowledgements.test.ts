import { expect, test } from "vitest";
import { Acknowledgements } from "../../../../teleproto/network/mtproto/packet/Acknowledgements";
import type { PacketBuilder } from "../../../../teleproto/network/mtproto/packet/PacketBuilder";
import type { Api } from "../../../../teleproto/tl";
import { Reader } from "../../../../teleproto/tl/binary/Reader";

function receipts() {
    const acks = new Acknowledgements();
    const write = (now: number) => {
        const written: string[][] = [];
        const packet = { add: ([bytes]: Buffer[]) => void written.push((new Reader(bytes).tgReadObject() as Api.MsgsAck).msgIds.map(String)) };
        acks.write(packet as unknown as PacketBuilder, now);
        return written;
    };
    return { acks, write };
}

test("receipts wait half a minute, or for a hundred of them", () => {
    const { acks, write } = receipts();
    expect([acks.dueAt, write(0)]).toEqual([Infinity, []]);
    acks.add(1n, 1000);
    for (let id = 2n; id < 100n; id++) acks.add(id, 20_000);
    expect(acks.dueAt).toBe(31_000);
    acks.add(100n, 20_500);
    expect(acks.dueAt).toBe(20_500);
    expect([write(20_500)[0].length, acks.dueAt]).toEqual([100, Infinity]);
});

test("the same message twice in a row gets one receipt", () => {
    const { acks, write } = receipts();
    for (const id of [5n, 5n, 7n, 5n]) acks.add(id, 0);
    expect(write(0)).toEqual([["5", "7", "5"]]);
});

test("receipts can be hurried, but only if there are some", () => {
    const { acks } = receipts();
    acks.hurry(10);
    expect(acks.dueAt).toBe(Infinity);
    acks.add(1n, 10);
    acks.hurry(20);
    expect(acks.dueAt).toBe(20);
});

test("a message takes 8192 receipts, the newest first, and the rest leaves at once", () => {
    const { acks, write } = receipts();
    for (let id = 1n; id <= 8194n; id++) acks.add(id, 0);
    const [first] = write(50);
    expect([first.length, first[0], first.at(-1), acks.dueAt]).toEqual([8192, "3", "8194", 50]);
    expect([write(50), acks.dueAt]).toEqual([[["1", "2"]], Infinity]);
});
