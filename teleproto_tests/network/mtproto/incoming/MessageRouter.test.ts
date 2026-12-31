import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { MessageRouter } from "../../../../teleproto/network/mtproto/incoming/MessageRouter";
import type { RpcAnswers } from "../../../../teleproto/network/mtproto/incoming/RpcAnswers";
import type { ServiceMessages } from "../../../../teleproto/network/mtproto/incoming/ServiceMessages";
import { LinkFault } from "../../../../teleproto/network/mtproto/LinkFault";
import type { Acknowledgements } from "../../../../teleproto/network/mtproto/packet/Acknowledgements";
import { Reader } from "../../../../teleproto/tl/binary/Reader";
import { GZIPPacked, readBody } from "../../../../teleproto/tl/core";
import { container, rpcResult } from "../../fakeServer";

const unknown = Buffer.from("78563412", "hex");
const update = new Api.UpdatesTooLong().getBytes();
const pong = new Api.Pong({ msgId: bigInt(1), pingId: bigInt(2) }).getBytes();
const parse = (bytes: Buffer) => readBody(new Reader(bytes), bytes.length);

/** Routes a packet and tells who got what. */
function routed(bytes: Buffer, seqNo = 1) {
    const got: string[] = [];
    const note = (who: string) => (body: unknown, msgId: bigint) => void got.push(`${who} ${body instanceof Error ? "error" : (body as object).constructor.name} ${msgId}`);
    const router = new MessageRouter(
        { add: (msgId: bigint) => void got.push(`receipt ${msgId}`) } as unknown as Acknowledgements,
        { handle: note("answers") } as unknown as RpcAnswers,
        { handle: note("service") } as unknown as ServiceMessages,
        { onUpdate: note("updates") }
    );
    router.route(9n, seqNo, parse(bytes), 0);
    return got;
}

test("every message goes to the one it is for", () => {
    expect(routed(update)).toEqual(["receipt 9", "updates UpdatesTooLong 9"]);
    expect(routed(pong, 0)).toEqual(["service Pong 9"]);
    expect(routed(rpcResult(bigInt(4), pong))).toEqual(["receipt 9", "answers RPCResult 9"]);
});

test("the messages of a container have IDs and receipts of their own", () => {
    const messages = [{ msgId: bigInt(5), body: update }, { msgId: bigInt(7), seqNo: 2, body: pong }, { msgId: bigInt(8), seqNo: 3, body: rpcResult(bigInt(4), pong) }];
    expect(routed(container(messages), 0)).toEqual(["receipt 5", "updates UpdatesTooLong 5", "service Pong 7", "receipt 8", "answers RPCResult 8"]);
});

test("a compressed message is unpacked and gets one receipt", () => {
    expect(routed(new GZIPPacked(update).toBytes())).toEqual(["receipt 9", "updates UpdatesTooLong 9"]);
    expect(routed(new GZIPPacked(container([{ msgId: bigInt(5), body: update }])).toBytes(), 0)).toEqual(["receipt 5", "updates UpdatesTooLong 5"]);
});

test("a message of an unknown type is an update that cannot be read, and harms no other one", () => {
    expect(routed(container([{ msgId: bigInt(5), body: unknown }, { msgId: bigInt(7), body: rpcResult(bigInt(4), pong) }]), 0)).toEqual([
        "receipt 5",
        "updates error 5",
        "receipt 7",
        "answers RPCResult 7",
    ]);
    expect(routed(new GZIPPacked(unknown).toBytes())).toEqual(["receipt 9", "updates error 9"]);
});

test.each([
    ["damaged", Buffer.concat([new GZIPPacked(update).toBytes().subarray(0, 8), Buffer.alloc(12, 1)]), true],
    ["packs a damaged container", new GZIPPacked(container([{ msgId: bigInt(5), body: update }]).subarray(0, 20)).toBytes(), false],
])("a gzip_packed that is %s costs the connection", (_what, bytes, endsSession) => {
    const route = () => routed(bytes);
    expect(route).toThrow(LinkFault);
    expect(route).toThrow(expect.objectContaining({ endsSession }));
});
