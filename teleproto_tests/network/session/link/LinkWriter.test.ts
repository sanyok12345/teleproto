import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../../../teleproto";
import type { Connection } from "../../../../teleproto/network/connection";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import { PACKET_HEAD, PacketCipher } from "../../../../teleproto/network/mtproto/packet/PacketCipher";
import { WorkingKey } from "../../../../teleproto/network/session/keys/WorkingKey";
import { Heartbeat } from "../../../../teleproto/network/session/link/Heartbeat";
import { LinkWriter } from "../../../../teleproto/network/session/link/LinkWriter";
import { DeliveryCheck } from "../../../../teleproto/network/session/requests/DeliveryCheck";
import { RequestBook } from "../../../../teleproto/network/session/requests/RequestBook";
import { RequestState } from "../../../../teleproto/network/session/requests/RequestState";
import { SessionState } from "../../../../teleproto/network/session/SessionState";
import { Reader } from "../../../../teleproto/tl/binary/Reader";
import { MessageContainer, type TLMessage } from "../../../../teleproto/tl/core";
import { knownKey } from "../../fakeServer";

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(PacketCipher.prototype, "seal").mockImplementation((packet, length) => packet.subarray(PACKET_HEAD, PACKET_HEAD + length));
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

const now = () => performance.now();
const question = () => new RequestState(new Api.help.GetConfig());

interface Written {
    names: string[];
    messages: TLMessage[];
}

function read(packet: Buffer): Written {
    const reader = new Reader(packet);
    const [msgId, seqNo] = [reader.readLong(), reader.readInt()];
    const obj = reader.readMessageBody(reader.readInt());
    const messages = obj instanceof MessageContainer ? obj.messages : [{ msgId, seqNo, obj } as TLMessage];
    return { messages, names: messages.map((message) => (message.obj as { className: string }).className) };
}

function writing({ hasSalt = true, send = async () => {} }: { hasSalt?: boolean; send?: () => Promise<void> } = {}) {
    const clock = new ServerClock();
    const state = new SessionState(clock);
    const salts = hasSalt ? [{ salt: 5n, validSince: 0, validUntil: Infinity }] : [];
    const key = new WorkingKey({ authKey: knownKey(), authorized: true, salts });
    key.introduced();
    const parts = { state, key, book: new RequestBook(() => {}), delivery: new DeliveryCheck(), heartbeat: new Heartbeat({ pace: "idle" }, now()) };
    const packets: Written[] = [];
    const onFailure = vi.fn();
    const connection = { usesRandomPadding: false, send: async (packet: Buffer) => (await send(), void packets.push(read(packet))) };
    const writer = new LinkWriter(connection as unknown as Connection, parts, { compressFrom: 128, header: () => Buffer.alloc(0) }, onFailure);
    const write = async () => {
        writer.write(now());
        await vi.advanceTimersByTimeAsync(0);
        return packets.splice(0);
    };
    const writeNames = async () => (await write()).map(({ names }) => names);
    const add = (count: number) => {
        const states = Array.from({ length: count }, question);
        for (const one of states) parts.book.add(one, now());
        writer.admitRequests();
        return states;
    };
    return { ...parts, writer, packets, write, writeNames, add, onFailure };
}

test("a packet has a fixed order: requests, receipts, salts, questions, cancellations and the ping at last", async () => {
    const { state: { acks }, delivery, add, write } = writing();
    delivery.dropAnswer(5n, now());
    delivery.dropAnswer(9n, now());
    delivery.ask("answer", 13n, now());
    delivery.ask("state", 17n, now());
    acks.add(21n, now());
    add(2);
    const [{ names, messages }] = await write();
    expect(names).toEqual(["help.GetConfig", "help.GetConfig", "MsgsAck", "GetFutureSalts", "MsgsStateReq", "MsgResendReq", "RpcDropAnswer", "RpcDropAnswer", "PingDelayDisconnect"]);
    expect(messages.map(({ seqNo }) => seqNo)).toEqual([1, 3, 4, 4, 4, 4, 4, 4, 4]);
    const ids = messages.map(({ msgId }) => msgId);
    expect(ids.every((id, index) => index === 0 || id.greater(ids[index - 1]))).toBe(true);
});

test("without a valid salt only the question for salts leaves, with receipts and questions, once a minute", async () => {
    const { add, state: { acks }, writeNames, writer, key } = writing({ hasSalt: false });
    add(1);
    acks.add(21n, now());
    expect(await writeNames()).toEqual([["MsgsAck", "GetFutureSalts"]]);
    expect([Math.round(writer.dueAt(now()) - now()), await writeNames()]).toEqual([60_000, []]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await writeNames()).toEqual([["GetFutureSalts"]]);
    writer.refused(now());
    expect(await writeNames()).toEqual([["GetFutureSalts"]]);
    key.salts.replace(7n, new ServerClock().at(now()));
    writer.refused(now());
    expect(await writeNames()).toEqual([["help.GetConfig", "PingDelayDisconnect"]]);
});

test("requests that become possible while a packet is written leave with the next one", async () => {
    const { book, state: { acks }, writeNames, writer } = writing();
    await writeNames();
    book.add(question(), now());
    acks.add(21n, now());
    acks.hurry(now());
    expect([writer.dueAt(now()) <= now(), await writeNames()]).toEqual([true, [["MsgsAck"]]]);
    expect([writer.dueAt(now()) <= now(), await writeNames(), writer.dueAt(now()) > now()]).toEqual([true, [["help.GetConfig"]], true]);
});

test("a thousand requests fill a packet, and cancellations take the room that is left", async () => {
    const { add, delivery, writeNames } = writing();
    delivery.dropAnswer(5n, now());
    add(1020);
    const [first, second] = await writeNames();
    expect([first.filter((name) => name === "help.GetConfig").length, first.includes("RpcDropAnswer")]).toEqual([1000, false]);
    expect(second).toEqual([...Array(20).fill("help.GetConfig"), "RpcDropAnswer"]);
});

test("a connection that is slow to take packets gets them one after another", async () => {
    const waiting: (() => void)[] = [];
    const { add, write, packets, onFailure } = writing({ send: () => new Promise((resolve) => waiting.push(resolve)) });
    add(1);
    await write();
    add(1);
    await write();
    expect([waiting.length, packets.length]).toEqual([1, 0]);
    waiting[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect([waiting.length, packets.map(({ names }) => names.length), onFailure.mock.calls.length]).toEqual([2, [3], 0]);
});

test("a connection that does not take a packet is reported", async () => {
    const failure = new Error("EPIPE");
    const { add, write, onFailure } = writing({ send: () => Promise.reject(failure) });
    add(1);
    await write();
    expect(onFailure.mock.calls).toEqual([[failure]]);
});

test("a ping names the time of the server by its number", async () => {
    const { write, state } = writing();
    const [{ messages }] = await write();
    const { obj, msgId } = messages.at(-1)!;
    const { pingId } = obj as Api.PingDelayDisconnect;
    expect(Math.abs(pingId.shiftRight(32).toJSNumber() - state.clock.at(now()))).toBeLessThan(2);
    expect(pingId.lesser(msgId)).toBe(true);
});
