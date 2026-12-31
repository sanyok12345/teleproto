import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { Logger } from "../../../../teleproto/extensions";
import { SaltPool } from "../../../../teleproto/network/mtproto/clock/SaltPool";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import { ServiceMessages, type ServiceTarget } from "../../../../teleproto/network/mtproto/incoming/ServiceMessages";
import { LinkFault } from "../../../../teleproto/network/mtproto/LinkFault";
import { futureSalt } from "../../fakeServer";

const NOW = 1_700_000_000;
const idAt = (seconds: number, low = 0) => (BigInt(NOW + seconds) << 32n) + BigInt(low);
const id = (value: bigint | number) => bigInt(String(value));

function service({ onTheirWay = [4n, 8n, 12n], asked = new Map<bigint, bigint[]>(), wasSequenceRefused = false } = {}) {
    const told: unknown[][] = [];
    const tell = (name: string) => (...parts: unknown[]) => void told.push([name, ...parts]);
    const target = {
        isOnItsWay: (msgId: bigint) => onTheirWay.includes(msgId),
        takeAnswered: (msgId: bigint) => (onTheirWay.includes(msgId) ? { request: {}, resolve: tell("answer"), reject: tell("error") } : undefined),
        takeAsked: (questionId: bigint) => asked.get(questionId),
        onSequenceRefused: () => {
            told.push(["sequence"]);
            return wasSequenceRefused;
        },
        ...Object.fromEntries(["onConfirmed", "onRefused", "onRejected", "onNewSession", "onAnswerReady", "onPong", "onKeyDestroyed"].map((name) => [name, tell(name.slice(2))])),
    } as unknown as ServiceTarget;
    const clock = new ServerClock();
    clock.observe(NOW, 0);
    const salts = new SaltPool({ salts: [] });
    const messages = new ServiceMessages(target, salts, clock, new Logger("none" as never));
    const hear = (body: unknown, msgId = idAt(0)) => {
        messages.handle(body, msgId, 0);
        return told.splice(0);
    };
    const faultOf = (body: unknown, msgId?: bigint) => {
        try {
            hear(body, msgId);
        } catch (error) {
            if (error instanceof LinkFault) return { endsSession: error.endsSession, told: told.splice(0) };
        }
        throw new Error("There was no fault");
    };
    return { hear, faultOf, clock, salts };
}

const refused = (errorCode: number) => new Api.BadMsgNotification({ badMsgId: id(4), badMsgSeqno: 1, errorCode });

test("receipts, answers that are ready and a new session are passed on", () => {
    const { hear } = service();
    expect(hear(new Api.MsgsAck({ msgIds: [id(4), id(8)] }))).toEqual([["Confirmed", 4n], ["Confirmed", 8n]]);
    expect(hear(new Api.MsgNewDetailedInfo({ answerMsgId: id(5), bytes: 1, status: 0 }))).toEqual([["AnswerReady", 5n, 0]]);
    expect(hear(new Api.NewSessionCreated({ firstMsgId: id(4), uniqueId: id(1), serverSalt: id(77) }))).toEqual([["NewSession", 4n, 0]]);
});

test("a pong answers a ping of the program, or tells when the session pinged", () => {
    const { hear, clock } = service();
    const pong = (msgId: bigint) => new Api.Pong({ msgId: id(msgId), pingId: id(idAt(-1)) });
    expect(hear(pong(4n))).toEqual([["answer", expect.any(Api.Pong)]]);
    expect(hear(pong(16n))).toEqual([["Pong", NOW - 1, 0]]);
    hear(pong(idAt(0)), idAt(-16));
    expect(clock.at(0)).toBeCloseTo(NOW - 16, 3);
});

test("salts are taken from every answer, whoever asked for them", () => {
    const { hear, salts } = service();
    const answer = (reqMsgId: bigint) => new Api.FutureSalts({ reqMsgId: id(reqMsgId), now: NOW, salts: [futureSalt(5, NOW - 1, NOW + 5000)] });
    expect([hear(answer(16n)), salts.current(NOW)]).toEqual([[], 5n]);
    expect(hear(answer(4n))).toEqual([["answer", expect.any(Api.FutureSalts)]]);
});

test("a wrong salt is replaced, and the message counts as refused", () => {
    const { hear, salts } = service();
    expect(hear(new Api.BadServerSalt({ badMsgId: id(4), badMsgSeqno: 0, errorCode: 48, newServerSalt: id(-7) }))).toEqual([["Refused", 4n, 0]]);
    expect(salts.current(NOW)).toBe(-7n);
});

test.each([
    [16, [["Refused", 4n, 0]]],
    [20, [["Refused", 4n, 0]]],
])("code %i only refuses the message", (code, told) => {
    expect(service().hear(refused(code))).toEqual(told);
});

test.each([
    [17, false, { endsSession: true, told: [] }],
    [18, false, { endsSession: false, told: [["Rejected", 4n, 18]] }],
    [19, false, { endsSession: false, told: [["Rejected", 4n, 19]] }],
    [32, false, { endsSession: false, told: [["sequence"]] }],
    [35, true, { endsSession: true, told: [["sequence"]] }],
    [64, false, { endsSession: false, told: [["Rejected", 4n, 64]] }],
    [99, false, { endsSession: false, told: [["Rejected", 4n, 99]] }],
])("code %i costs the connection (sequence refused before: %s)", (code, wasSequenceRefused, consequence) => {
    expect(service({ wasSequenceRefused }).faultOf(refused(code))).toEqual(consequence);
});

test("a message from the future takes the time of its refusal", () => {
    const { faultOf, clock } = service();
    faultOf(refused(17), idAt(-3600));
    expect([clock.at(0), clock.isReliable]).toEqual([expect.closeTo(NOW - 3600, 3), false]);
});

test("states: received ones are confirmed, unknown and lost ones are refused, others are left alone", () => {
    const { hear } = service({ asked: new Map([[20n, [4n, 8n, 12n, 16n]]]) });
    const answer = (info: number[]) => hear(new Api.MsgsStateInfo({ reqMsgId: id(20), info: Buffer.from(info) }));
    expect(answer([4, 1, 0, 1])).toEqual([["Confirmed", 4n], ["Refused", 8n, 0], ["Refused", 12n, 0]]);
    expect(answer([0xc4, 0xa2, 0xe5, 4])).toEqual([["Confirmed", 4n], ["Refused", 8n, 0]]);
    expect(hear(new Api.MsgsAllInfo({ msgIds: [id(4), id(8)], info: Buffer.from([3, 4]) }))).toEqual([["Refused", 4n, 0], ["Confirmed", 8n]]);
});

test("states that fit no question cost the connection", () => {
    const { faultOf } = service({ asked: new Map([[20n, [4n, 8n]]]) });
    const nobody = { endsSession: false, told: [] };
    expect(faultOf(new Api.MsgsStateInfo({ reqMsgId: id(24), info: Buffer.from([4]) }))).toEqual(nobody);
    expect(faultOf(new Api.MsgsStateInfo({ reqMsgId: id(20), info: Buffer.from([4]) }))).toEqual(nobody);
    expect(faultOf(new Api.MsgsAllInfo({ msgIds: [id(4)], info: Buffer.alloc(0) }))).toEqual(nobody);
});

test("an answer that was announced is asked for if anybody waits for it", () => {
    const { hear } = service();
    const info = (msgId: number, status: number) => hear(new Api.MsgDetailedInfo({ msgId: id(msgId), answerMsgId: id(5), bytes: 1, status }));
    expect([info(4, 4), info(4, 0), info(4, 5), info(4, 1), info(16, 4)]).toEqual([
        [["Confirmed", 4n], ["AnswerReady", 5n, 0]],
        [["Confirmed", 4n], ["AnswerReady", 5n, 0]],
        [["AnswerReady", 5n, 0]],
        [["Refused", 4n, 0]],
        [],
    ]);
});

test("a destroyed key is reported, questions of the server and unknown things are ignored", () => {
    const { hear } = service();
    for (const answer of [new Api.DestroyAuthKeyOk(), new Api.DestroyAuthKeyNone(), new Api.DestroyAuthKeyFail()]) expect(hear(answer)).toEqual([["KeyDestroyed", answer]]);
    for (const body of [new Api.MsgsStateReq({ msgIds: [id(1)] }), new Api.MsgResendReq({ msgIds: [id(1)] }), undefined, 7]) expect(hear(body)).toEqual([]);
});
