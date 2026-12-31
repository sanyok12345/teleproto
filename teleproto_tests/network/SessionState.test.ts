import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { IGE } from "../../teleproto/crypto/IGE";
import { Logger } from "../../teleproto/extensions/Logger";
import { DuplicateMessageError, InvalidAuthKeyError, SessionState } from "../../teleproto/network/mtproto/SessionState";
import { readHashed } from "../../teleproto/network/mtproto/authKeyExchange";
import { Api } from "../../teleproto";
import { RPCResult } from "../../teleproto/tl/core";

const key = Buffer.alloc(256, 42);
const hash = createHash("sha1").update(key).digest();
const session = () => new SessionState(new AuthKey(key, hash), new Logger());
const sha256 = (left: Buffer, right: Buffer) => createHash("sha256").update(left).update(right).digest();

function reply(state: SessionState, msgId: bigInt.BigInteger, length = 16): Buffer {
    const data = Buffer.alloc(64, 0xaa);
    data.writeBigInt64LE(0n, 0);
    data.writeBigInt64LE(BigInt(state.sessionId.toString()), 8);
    data.writeBigInt64LE(BigInt(msgId.toString()), 16);
    data.writeInt32LE(1, 24);
    data.writeInt32LE(length, 28);
    data.writeUInt32LE(RPCResult.CONSTRUCTOR_ID, 32);
    data.writeBigInt64LE(17n, 36);
    data.writeUInt32LE(0x997275b5, 44);
    const msgKey = sha256(key.subarray(96, 128), data).subarray(8, 24);
    const a = sha256(msgKey, key.subarray(8, 44));
    const b = sha256(key.subarray(48, 84), msgKey);
    const aes = new IGE(
        Buffer.concat([a.subarray(0, 8), b.subarray(8, 24), a.subarray(24)]),
        Buffer.concat([b.subarray(0, 8), a.subarray(8, 24), b.subarray(24)])
    );
    try {
        return Buffer.concat([hash.subarray(-8), msgKey, aes.encryptIge(data)]);
    } finally {
        aes.dispose();
    }
}

afterEach(() => {
    vi.useRealTimers();
});

test("encrypted RPC replies exclude random padding and are delivered only once", async () => {
    const state = session();
    const id = state.newMsgId().add(1);
    const packet = reply(state, id);
    const result = await state.decryptMessageData(Buffer.from(packet));
    expect(result.obj).toBeInstanceOf(RPCResult);
    expect((result.obj as RPCResult).body).toEqual(Buffer.from("b5757299", "hex"));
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
    await expect(state.decryptMessageData(reply(session(), id))).rejects.toThrow(/session ID/);
    await expect(state.decryptMessageData(reply(state, id, 24))).rejects.toThrow(/length/);
    expect(state.hasReceived(id)).toBe(false);
});

test("client message IDs advance in steps of four when the clock stalls or goes back", () => {
    vi.useFakeTimers({ now: 1700000000000 });
    const state = session();
    const first = state.newMsgId();
    expect(first.mod(4).isZero()).toBe(true);
    expect(state.newMsgId().minus(first).toJSNumber()).toBe(4);
    vi.setSystemTime(Date.now() - 1000);
    expect(state.newMsgId().minus(first).toJSNumber()).toBe(8);
    expect([false, true, false, false, true].map((content) => state.nextSeqNo(content))).toEqual([0, 1, 2, 2, 3]);
    state.reset();
    expect(state.nextSeqNo(true)).toBe(1);
});

test("messages are read although the clock of the computer is set by an hour meanwhile", async () => {
    vi.useFakeTimers({ now: 1700000000000 });
    const state = session();
    const receive = (second: number) => state.decryptMessageData(reply(state, bigInt(1700000000 + second).shiftLeft(32).add(1)));
    await receive(0);
    vi.setSystemTime(Date.now() + 3_600_000);
    await receive(1);
    vi.setSystemTime(Date.now() - 7_200_000);
    await receive(2);
    await expect(receive(-400)).rejects.toThrow(/too old/);
});

test("an update is new once, whatever message it comes in", () => {
    const state = session();
    const id = bigInt(5);
    expect([state.isNewUpdate(id), state.isNewUpdate(id), state.isNewUpdate(bigInt(1))]).toEqual([true, false, true]);
    state.reset();
    expect(state.isNewUpdate(id)).toBe(true);
});

test("the answer of a key exchange has to match its hash", async () => {
    const pong = new Api.Pong({ msgId: bigInt(1), pingId: bigInt(2) }).getBytes();
    const answer = (hash: Buffer, padding: number) => Buffer.concat([hash, pong, Buffer.alloc(padding)]);
    const right = createHash("sha1").update(pong).digest();
    expect(await readHashed(answer(right, 15))).toBeInstanceOf(Api.Pong);
    await expect(readHashed(answer(Buffer.alloc(20), 0))).rejects.toThrow("Invalid hash");
    await expect(readHashed(answer(right, 16))).rejects.toThrow("Invalid hash");
});
