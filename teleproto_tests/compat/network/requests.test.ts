import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { PendingRequests } from "../../../teleproto/compat/network/PendingRequests";
import { ReceivedIdsManager } from "../../../teleproto/compat/network/ReceivedIds";
import { RequestState, expectsAnswer, readResult } from "../../../teleproto/compat/network/RequestState";
import { Reader } from "../../../teleproto/tl/binary/Reader";
import { nearest } from "../../network/openSession";

const BASE = 7_000_000_000_000_000_000n;
const id = (offset: number) => bigInt(BASE + BigInt(offset));

function request(offset: number, container?: number) {
    const state = new RequestState(new Api.Ping({ pingId: id(offset) }));
    state.msgId = id(offset);
    if (container !== undefined) state.containerId = id(container);
    return state;
}

test("pending requests distinguish adjacent 64 bit IDs across wrapper instances", () => {
    const pending = new PendingRequests();
    const [first, second] = [request(1), request(2)];
    for (const state of [first, second]) pending.add(state);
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

test("tracks the newest 1000 IDs at least after out-of-order deliveries", () => {
    const ids = new ReceivedIdsManager();
    for (let i = 1; i <= 1000; i++) expect(ids.registerMsgId(id(i * 2))).toBe("success");
    expect(ids.registerMsgId(id(1))).toBe("tooOld");
    expect(ids.registerMsgId(id(2))).toBe("duplicate");
    expect(ids.registerMsgId(id(1999))).toBe("success");
    ids.shrink();
    expect([4, 1999, 2000, 2001].map((offset) => ids.has(id(offset)))).toEqual([true, true, true, false]);
    expect(ids.registerMsgId(id(1999))).toBe("duplicate");
    ids.clear();
    expect(ids.registerMsgId(id(1))).toBe("success");
});

test("a request that follows another waits for its end", async () => {
    const [first, second] = [request(1), request(2)];
    expect([second.after, await second.isReady()]).toEqual([undefined, undefined]);
    second.after = first;
    expect([second.after === first, second.follows]).toEqual([true, [first]]);
    let isReady = false;
    void second.isReady().then(() => (isReady = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(isReady).toBe(false);
    first.finished.resolve();
    await second.isReady();
    second.after = undefined;
    expect(second.follows).toEqual([]);
});

test("a request tells how it was sent", () => {
    const state = new RequestState(new Api.help.GetNearestDc());
    expect([state.msgId, state.containerId, state.sentAt, state.acknowledged, state.initWrapped, state.cancelled]).toEqual([undefined, undefined, undefined, false, false, false]);
    state.sending = { msgId: BASE + 8n, envelope: { containerId: BASE + 12n }, at: performance.now() - 1000, fate: "received" };
    expect([`${state.msgId}`, `${state.containerId}`, Math.round((Date.now() - state.sentAt!) / 100), state.acknowledged]).toEqual([`${id(8)}`, `${id(12)}`, 10, true]);
});

test("the result of a request is read by its type", () => {
    const question = new Api.help.GetNearestDc();
    expect(readResult(question, new Reader(nearest(4).getBytes()))).toMatchObject({ className: "NearestDc", thisDc: 4 });
    expect([expectsAnswer(question), expectsAnswer(new Api.MsgsAck({ msgIds: [] }))]).toEqual([true, false]);
});
