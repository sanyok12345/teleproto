import { expect, test } from "vitest";
import bigInt from "big-integer";
import type { PacketBuilder } from "../../../../teleproto/network/mtproto/packet/PacketBuilder";
import { DeliveryCheck } from "../../../../teleproto/network/session/requests/DeliveryCheck";
import { Reader } from "../../../../teleproto/tl/binary/Reader";

function check() {
    const delivery = new DeliveryCheck();
    let lastId = 0n;
    const write = (now = 0, room = 1000) => {
        const messages: { id: bigint; text: string; ids: string[] }[] = [];
        const envelope = { containerId: (lastId += 100n) };
        const add = ([bytes]: Buffer[]) => {
            const { className, msgIds, reqMsgId } = new Reader(bytes).tgReadObject() as any;
            const ids = (msgIds ?? [reqMsgId]).map((id: bigInt.BigInteger) => `${id}`);
            messages.push({ id: ++lastId, text: `${className} ${ids}`, ids });
            return lastId;
        };
        delivery.write({ add, envelope } as unknown as PacketBuilder, room, now);
        return { messages, texts: messages.map(({ text }) => text), containerId: envelope.containerId };
    };
    return { delivery, write };
}

test("a question about a request leaves at once, one about an answer and a cancellation after a millisecond", () => {
    const dueAfter = (act: (delivery: DeliveryCheck) => void) => {
        const { delivery } = check();
        act(delivery);
        return delivery.dueAt;
    };
    const acts = [(delivery: DeliveryCheck) => delivery.ask("state", 1n, 50), (delivery: DeliveryCheck) => delivery.ask("answer", 1n, 50), (delivery: DeliveryCheck) => delivery.dropAnswer(1n, 50), () => {}];
    expect(acts.map(dueAfter)).toEqual([50, 51, 51, Infinity]);
});

test("questions come before cancellations, and nothing is left over", () => {
    const { delivery, write } = check();
    for (const id of [5n, 9n]) delivery.dropAnswer(id, 0);
    delivery.ask("answer", 13n, 0);
    for (const id of [17n, 21n]) delivery.ask("state", id, 0);
    expect(write().texts).toEqual(["MsgsStateReq 17,21", "MsgResendReq 13", "RpcDropAnswer 5", "RpcDropAnswer 9"]);
    expect([delivery.dueAt, write().texts]).toEqual([Infinity, []]);
});

test("a question names 8192 messages, the latest first, and the rest leaves at once", () => {
    const { delivery, write } = check();
    for (let id = 1n; id <= 8194n; id++) delivery.ask("state", id, 0);
    const [first] = write(7).messages;
    expect([first.ids.length, first.ids[0], delivery.dueAt]).toEqual([8192, "3", 7]);
    expect([write(7).texts, delivery.dueAt]).toEqual([["MsgsStateReq 1,2"], Infinity]);
});

test("cancellations take only the room that requests leave", () => {
    const { delivery, write } = check();
    for (const id of [1n, 2n, 3n]) delivery.dropAnswer(id, 0);
    expect([write(0, 0).texts, write(0, 2).texts, write(0).texts]).toEqual([[], ["RpcDropAnswer 2", "RpcDropAnswer 3"], ["RpcDropAnswer 1"]]);
});

test("a refused question is asked again, alone or with its container, a cancellation is not", () => {
    for (const isContainer of [true, false]) {
        const { delivery, write } = check();
        delivery.ask("state", 5n, 0);
        delivery.ask("answer", 7n, 0);
        delivery.dropAnswer(9n, 0);
        const { messages, containerId } = write();
        delivery.refused(1n, 0);
        expect(delivery.dueAt).toBe(Infinity);
        delivery.refused(isContainer ? containerId : messages[1].id, 0);
        expect(delivery.takeAsked(messages[0].id)).toEqual(isContainer ? undefined : [5n]);
        expect(write().texts).toEqual(isContainer ? ["MsgsStateReq 5", "MsgResendReq 7"] : ["MsgResendReq 7"]);
    }
});

test("only the last hundred questions of a connection are remembered", () => {
    const { delivery, write } = check();
    const questions = Array.from({ length: 101 }, (_, index) => (delivery.ask("answer", BigInt(index), 0), write().messages[0].id));
    delivery.refused(questions[0], 0);
    expect(delivery.dueAt).toBe(Infinity);
    delivery.refused(questions[1], 0);
    expect(write().texts).toEqual(["MsgResendReq 1"]);
});

test("an answer about states belongs to its question, and only once", () => {
    const { delivery, write } = check();
    delivery.ask("state", 5n, 0);
    delivery.ask("answer", 7n, 0);
    const [state, answer] = write().messages;
    expect([delivery.takeAsked(answer.id), delivery.takeAsked(state.id), delivery.takeAsked(state.id)]).toEqual([undefined, [5n], undefined]);
});
