import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Writer } from "../../teleproto/tl/binary/Writer";
import { PendingRequests } from "../../teleproto/network/mtproto/PendingRequests";
import { ReceivedIdsManager } from "../../teleproto/network/mtproto/ReceivedIds";
import { RequestState } from "../../teleproto/network/mtproto/RequestState";
import { SessionState } from "../../teleproto/network/mtproto/SessionState";
import { Logger } from "../../teleproto/extensions/Logger";

const base = 7000000000000000000n;
const id = (offset: number) => bigInt(base + BigInt(offset));

function request(offset: number, container?: number) {
    const state = new RequestState(new Api.Ping({ pingId: id(offset) }));
    state.msgId = id(offset);
    if (container !== undefined) state.containerId = id(container);
    return state;
}

afterEach(() => {
    vi.useRealTimers();
});

test("pending requests distinguish adjacent 64 bit IDs across wrapper instances", () => {
    const pending = new PendingRequests();
    const first = request(1);
    const second = request(2);
    pending.add(first);
    pending.add(second);
    expect(pending.size).toBe(2);
    expect(pending.get(bigInt("7000000000000000001"))).toBe(first);
    expect(pending.take(id(2))).toBe(second);
    expect(pending.take(id(2))).toBeUndefined();
    pending.delete(id(1));
    expect(pending.size).toBe(0);
});

test("takes a container in insertion order without removing unrelated messages", () => {
    const pending = new PendingRequests();
    const batch = [request(1, 21), request(2, 22), request(3, 21), request(4)];
    for (const state of batch) pending.add(state);
    expect(pending.takeMessage(id(21))).toEqual([batch[0], batch[2]]);
    expect(pending.takeMessage(id(21))).toEqual([]);
    expect(pending.takeMessage(id(4))).toEqual([batch[3]]);
    expect(pending.values()).toEqual([batch[1]]);
    pending.clear();
    expect(pending.size).toBe(0);
});

test("tracks only the newest 1000 IDs after out-of-order deliveries", () => {
    const ids = new ReceivedIdsManager();
    for (let i = 1; i <= 1000; i++) expect(ids.registerMsgId(id(i * 2))).toBe("success");
    expect(ids.registerMsgId(id(1))).toBe("tooOld");
    expect(ids.registerMsgId(id(2))).toBe("duplicate");
    expect(ids.registerMsgId(id(1999))).toBe("success");
    ids.shrink();
    expect(ids.has(id(2))).toBe(false);
    expect(ids.has(id(4))).toBe(true);
    expect(ids.has(id(1999))).toBe(true);
    expect(ids.has(id(2000))).toBe(true);
    expect(ids.registerMsgId(id(1999))).toBe("duplicate");
    ids.clear();
    expect(ids.registerMsgId(id(1))).toBe("success");
});

test("writes the original msg_id, seq_no, length and invokeAfterMsg bytes", async () => {
    const state = new SessionState(undefined, new Logger());
    const writer = new Writer();
    const data = new Api.Ping({ pingId: id(17) }).getBytes();
    const result = await state.writeDataAsMessage(writer, data, true, id(4), id(8));
    expect(bigInt.isInstance(result)).toBe(true);
    const packet = writer.finish();
    expect(packet.readBigInt64LE(0)).toBe(base + 8n);
    expect(packet.readInt32LE(8)).toBe(1);
    expect(packet.readInt32LE(12)).toBe(data.length + 12);
    expect(packet.readUInt32LE(16)).toBe(Api.InvokeAfterMsg.CONSTRUCTOR_ID);
    expect(packet.readBigInt64LE(20)).toBe(base + 4n);
    expect(packet.subarray(28)).toEqual(data);
});

test("keeps exact big-integer values and decimal strings at the TL and JSON boundaries", () => {
    const original = new Api.MsgsAck({ msgIds: [id(1), id(2), bigInt(-1)] });
    const decoded: Api.MsgsAck = new Reader(original.getBytes()).tgReadObject();
    expect(decoded.msgIds.every((value) => bigInt.isInstance(value))).toBe(true);
    expect(decoded.msgIds[0].eq(id(1))).toBe(true);
    expect(decoded.msgIds[2].toJSNumber()).toBe(-1);
    expect(JSON.parse(JSON.stringify(decoded)).msgIds).toEqual(["7000000000000000001", "7000000000000000002", "-1"]);
    expect(decoded.getBytes()).toEqual(original.getBytes());
});

test("keeps fractional timestamps and resets the sequence of IDs after time correction", () => {
    vi.useFakeTimers({ now: 1700000000750 });
    const state = new SessionState(undefined, new Logger());
    const previous = state.newMsgId();
    expect(previous.toString()).toBe(((1700000000n << 32n) + 0xc0000000n).toString());
    const corrected = previous.subtract(bigInt.one.shiftLeft(32));
    expect(state.updateTimeOffset(corrected)).toBe(-1);
    expect(state.newMsgId().equals(corrected)).toBe(true);
    expect(() => JSON.stringify(state)).not.toThrow();
});
