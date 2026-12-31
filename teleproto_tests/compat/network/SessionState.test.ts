import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { AuthKey } from "../../../teleproto/crypto/AuthKey";
import { InvalidBufferError } from "../../../teleproto/errors";
import { Logger } from "../../../teleproto/extensions";
import { DuplicateMessageError, InvalidAuthKeyError, SessionState } from "../../../teleproto/compat/network/SessionState";
import { Api } from "../../../teleproto";
import { Writer } from "../../../teleproto/tl/binary/Writer";
import { RPCResult } from "../../../teleproto/tl/core";
import { ige, packetKeys, sha1, sha256 } from "../../network/ige";

const KEY = Buffer.alloc(256, 42);
const HASH = sha1(KEY);
const BASE = 7_000_000_000_000_000_000n;
const session = (securityChecks?: boolean) => new SessionState(new AuthKey(KEY, HASH), new Logger("none" as never), securityChecks);

afterEach(() => void vi.useRealTimers());

/** An answer "yes" to request 17, as the server sends it. */
function reply(state: SessionState, msgId: bigInt.BigInteger, length = 16, size = 64): Buffer {
    const plain = Buffer.alloc(size, 0xaa);
    plain.writeBigInt64LE(0n, 0);
    plain.writeBigInt64LE(BigInt(state.sessionId.toString()), 8);
    plain.writeBigInt64LE(BigInt(msgId.toString()), 16);
    plain.writeInt32LE(1, 24);
    plain.writeInt32LE(length, 28);
    plain.writeUInt32LE(RPCResult.CONSTRUCTOR_ID, 32);
    plain.writeBigInt64LE(17n, 36);
    plain.writeUInt32LE(0x997275b5, 44);
    const msgKey = sha256(KEY.subarray(96, 128), plain).subarray(8, 24);
    const { aesKey, iv } = packetKeys(KEY, msgKey, 8);
    return Buffer.concat([HASH.subarray(-8), msgKey, ige("encrypt", aesKey, iv, plain)]);
}

test("encrypted RPC replies exclude random padding and are delivered only once", async () => {
    const state = session();
    const id = state.newMsgId().add(1);
    const packet = reply(state, id);
    const { obj } = await state.decryptMessageData(Buffer.from(packet));
    expect(obj).toBeInstanceOf(RPCResult);
    expect((obj as RPCResult).body).toEqual(Buffer.from("b5757299", "hex"));
    expect(state.hasReceived(id)).toBe(true);
    await expect(state.decryptMessageData(packet)).rejects.toBeInstanceOf(DuplicateMessageError);
    state.reset();
    expect(state.hasReceived(id)).toBe(false);
});

test("rejects damaged packets and mismatched sessions before recording their IDs", async () => {
    const state = session();
    const id = state.newMsgId().add(1);
    const damaged = reply(state, id);
    damaged[damaged.length - 1] ^= 1;
    await expect(state.decryptMessageData(damaged)).rejects.toThrow(/msg_key/);
    await expect(state.decryptMessageData(Buffer.alloc(64))).rejects.toBeInstanceOf(InvalidAuthKeyError);
    await expect(state.decryptMessageData(Buffer.alloc(4))).rejects.toBeInstanceOf(InvalidBufferError);
    await expect(state.decryptMessageData(reply(session(), id))).rejects.toThrow(/session ID/);
    await expect(state.decryptMessageData(reply(state, id, 24))).rejects.toThrow(/length/);
    expect(state.hasReceived(id)).toBe(false);
});

test("a program that turned the checks off gets every message", async () => {
    const state = session(false);
    const packet = reply(session(), bigInt(1_000_000_000).shiftLeft(32));
    for (let i = 0; i < 2; i++) expect((await state.decryptMessageData(Buffer.from(packet))).obj).toBeInstanceOf(RPCResult);
});

test("a program that sends packets itself finds the salt, the session and the message in them", async () => {
    const state = session();
    expect(state.salt.isZero()).toBe(true);
    const saltOf = async () => {
        const packet = await state.encryptMessageData(Buffer.alloc(8, 5));
        const { aesKey, iv } = packetKeys(KEY, packet.subarray(8, 24), 0);
        const plain = ige("decrypt", aesKey, iv, packet.subarray(24));
        expect([plain.readBigInt64LE(8).toString(), plain.subarray(16, 24)]).toEqual([`${state.sessionId}`, Buffer.alloc(8, 5)]);
        return plain.readBigInt64LE(0);
    };
    const first = await saltOf();
    state.salt = bigInt(-9);
    expect([first, await saltOf(), state.salt.toJSNumber()]).toEqual([0n, -9n, -9]);
    vi.useFakeTimers({ now: Date.now() + 86_400_000 });
    expect(state.salt.toJSNumber()).toBe(-9);
    await expect(new SessionState(undefined, new Logger("none" as never)).encryptMessageData(Buffer.alloc(8))).rejects.toThrow("unset");
});

test("message IDs are divisible by four and only grow, sequence numbers count the content", () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const state = session();
    let last = state.newMsgId();
    expect([bigInt.isInstance(last), last.shiftRight(32).toJSNumber()]).toEqual([true, 1_700_000_000]);
    for (let i = 0; i < 100; i++) {
        if (i === 50) vi.setSystemTime(Date.now() - 1000);
        const next = state.newMsgId();
        expect([next.greater(last), next.mod(4).isZero()]).toEqual([true, true]);
        last = next;
    }
    expect([false, true, false, false, true].map((content) => state.nextSeqNo(content))).toEqual([0, 1, 2, 2, 3]);
    state.reset();
    expect(state.nextSeqNo(true)).toBe(1);
});

test("a corrected time moves the next IDs, also backwards, and can be read as the lead of the server", () => {
    vi.useFakeTimers({ now: 1_700_000_000_750 });
    const state = session();
    const previous = state.newMsgId();
    expect([state.timeOffset, state.updateTimeOffset(previous.subtract(bigInt.one.shiftLeft(32)))]).toEqual([expect.closeTo(0, 2), expect.closeTo(-1, 2)]);
    expect(state.newMsgId().lesser(previous)).toBe(true);
    state.timeOffset = 100;
    expect([state.timeOffset, state.newMsgId().shiftRight(32).toJSNumber()]).toEqual([expect.closeTo(100, 2), 1_700_000_100]);
});

test("writes the original msg_id, seq_no, length and invokeAfterMsg bytes", async () => {
    const state = new SessionState(undefined, new Logger("none" as never));
    const writer = new Writer();
    const data = new Api.Ping({ pingId: bigInt(17) }).getBytes();
    const result = await state.writeDataAsMessage(writer, data, true, bigInt(BASE + 4n), bigInt(BASE + 8n));
    expect(bigInt.isInstance(result)).toBe(true);
    const packet = writer.finish();
    expect([packet.readBigInt64LE(0), packet.readInt32LE(8), packet.readInt32LE(12)]).toEqual([BASE + 8n, 1, data.length + 12]);
    expect([packet.readUInt32LE(16), packet.readBigInt64LE(20), packet.subarray(28)]).toEqual([Api.InvokeAfterMsg.CONSTRUCTOR_ID, BASE + 4n, data]);
});

test("a state can be written to a log", () => {
    const state = session();
    state.salt = bigInt(5);
    expect(JSON.parse(JSON.stringify(state))).toEqual({ sessionId: `${state.sessionId}`, salt: "5", timeOffset: expect.closeTo(0, 2) });
});
