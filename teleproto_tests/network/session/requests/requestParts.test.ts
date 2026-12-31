import { inflateSync } from "node:zlib";
import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { requestParts } from "../../../../teleproto/network/session/requests/requestParts";
import { RequestState } from "../../../../teleproto/network/session/requests/RequestState";
import { Reader } from "../../../../teleproto/tl/binary/Reader";

const GZIP_PACKED = 0x3072cfa1;
const header = Buffer.from("0102030405060708", "hex");
const text = (length: number) => new RequestState(new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "x".repeat(length) }));
const joined = (state: RequestState, after: bigint[] = [], head?: Buffer) => Buffer.concat(requestParts(state, state.body(1n, 128), after, head && (() => head)));

test("the header comes first, then the order, and only the request itself is compressed", () => {
    const state = text(400);
    const bytes = joined(state, [8n], header);
    expect([bytes.subarray(0, 8), bytes.readUInt32LE(8), bytes.readBigInt64LE(12), bytes.readUInt32LE(20)]).toEqual([header, Api.InvokeAfterMsg.CONSTRUCTOR_ID, 8n, GZIP_PACKED]);
    expect(inflateSync(bytes.subarray(25))).toEqual(state.data);
});

test("a request that follows several messages names all of them", () => {
    const state = text(1);
    const { msgIds, query } = new Reader(joined(state, [8n, 12n])).tgReadObject() as Api.InvokeAfterMsgs;
    expect([msgIds.map(String), (query as Api.AnyRequest).getBytes()]).toEqual([["8", "12"], state.data]);
});

test("a request that names the layer itself gets no second header, a service request none at all", () => {
    const own = new Api.InvokeWithLayer({ layer: 1, query: new Api.help.GetConfig() });
    for (const request of [own, new Api.Ping({ pingId: bigInt(1) }), new Api.GetFutureSalts({ num: 1 })]) {
        const state = new RequestState(request);
        expect(joined(state, [], header)).toEqual(state.data);
    }
});

test("a request above a megabyte is refused, however well it could be compressed", () => {
    expect(joined(text(1_044_000)).length).toBeLessThan(5000);
    expect(() => joined(text(1_045_000))).toThrow(/^messages\.SendMessage payload of \d+ bytes is too big$/);
});
