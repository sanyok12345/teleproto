import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { readResult } from "../../teleproto/network/mtproto/RequestState";

const vector = "15c4b51c";
const reader = (hex: string) => new Reader(Buffer.from(hex, "hex"));

test("reads boxed and nested vectors through both reader entry points", () => {
    const hex = vector + "02000000b5757299" + vector + "01000000379779bc";
    expect(reader(hex).tgReadObject()).toEqual([true, [false]]);
    expect(reader(hex).tgReadVector()).toEqual([true, [false]]);
    expect(reader(vector + "00000000").tgReadVector()).toEqual([]);
});

test("reads a bare vector of bare salts without constructor tags", () => {
    const salts = new Api.FutureSalts({
        reqMsgId: bigInt(11),
        now: 22,
        salts: [new Api.FutureSalt({ validSince: 33, validUntil: 44, salt: bigInt(55) })],
    });
    const bytes = salts.getBytes();
    expect(bytes.length).toBe(36);
    const result = new Reader(bytes).tgReadObject();
    expect(result.salts[0]).toBeInstanceOf(Api.FutureSalt);
    expect(result.salts[0].salt.toString()).toBe("55");
    expect(result.getBytes()).toEqual(bytes);
});

test("reads primitive vector results with signed values, including wrapped queries", () => {
    const query = new Api.contacts.GetContactIDs({});
    const request = new Api.InvokeAfterMsg({ msgId: bigInt.one, query });
    expect(readResult(request, reader(vector + "02000000ffffffff05000000"))).toEqual([-1, 5]);
    const longs = new Api.messages.ReceivedQueue({});
    expect(readResult(longs, reader(vector + "01000000ffffffffffffffff"))).toEqual([bigInt.minusOne]);
    expect(readResult(new Api.messages.GetTranscriptionLangs({}), reader(vector + "0200000002656e0002727500"))).toEqual(["en", "ru"]);
});

test.each(["ffffffff", "ffffff7f", "02000000"])("rejects impossible item counts %s before reading any member", (count) => {
    const data = vector + count + "b5757299";
    const input = reader(data);
    expect(() => input.tgReadObject()).toThrow(/vector length/i);
    expect(input.tellPosition()).toBe(8);
    expect(() => reader(data).tgReadVector()).toThrow(/vector length/i);
    expect(() => reader("634744f7" + data).tgReadObject()).toThrow(/vector length/i);
    expect(() => readResult(new Api.contacts.GetContactIDs({}), reader(data))).toThrow(/vector length/i);
});

test("checks vector byte lengths against the encoded width of longs", () => {
    const data = vector + "0100000000000000";
    expect(() => readResult(new Api.messages.ReceivedQueue({}), reader(data))).toThrow(/vector length/i);
    expect(() => reader("081a867d" + data).tgReadObject()).toThrow(/vector length/i);
});

test("requires a vector tag on boxed fields and RPC results", () => {
    const data = "0000000000000000";
    expect(() => reader(data).tgReadVector()).toThrow(/vector/i);
    expect(() => reader("634744f7" + data).tgReadObject()).toThrow(/vector/i);
    expect(() => readResult(new Api.messages.ReceivedQueue({}), reader(data))).toThrow(/vector/i);
});
