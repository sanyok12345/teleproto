import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { GZIPPacked, MessageContainer, RPCResult } from "../../teleproto/tl/core";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Writer } from "../../teleproto/tl/binary/Writer";
import { PlainSender } from "../../teleproto/network/mtproto/PlainSender";
import type { Connection } from "../../teleproto/network/connection/Connection";
import { Logger } from "../../teleproto/extensions/Logger";
import { TypeNotFoundError } from "../../teleproto/errors";

function rpc(data: Buffer) {
    const writer = new Writer();
    writer.uint(RPCResult.CONSTRUCTOR_ID);
    writer.long(bigInt(57));
    writer.raw(data);
    return writer.finish();
}

function container(messages: Buffer[], count = messages.length) {
    const writer = new Writer();
    writer.uint(MessageContainer.CONSTRUCTOR_ID);
    writer.int(count);
    for (const [index, message] of messages.entries()) {
        writer.long(bigInt(4 * index + 1));
        writer.int(index);
        writer.int(message.length);
        writer.raw(message);
    }
    return writer.finish();
}

const yes = Buffer.from("b5757299", "hex");
const pong = new Api.Pong({ msgId: bigInt.one, pingId: bigInt(9) }).getBytes();

test("an RPC body ends before the next container message", () => {
    const reader = new Reader(container([rpc(yes), pong]));
    const result: MessageContainer = reader.tgReadObject();
    const [first, second] = result.messages;
    expect(first.obj).toBeInstanceOf(RPCResult);
    expect((first.obj as RPCResult).body).toEqual(yes);
    expect(second.seqNo).toBe(1);
    expect(second.obj).toBeInstanceOf(Api.Pong);
    expect(reader.tellPosition()).toBe(reader.getBuffer().length);
});

test("decodes compressed replies and RPC errors independently", () => {
    const packed = new GZIPPacked(pong).toBytes();
    const error = new Api.RpcError({ errorCode: 400, errorMessage: "BAD_REQUEST" });
    const input = container([rpc(packed), rpc(error.getBytes())]);
    const result: MessageContainer = new Reader(input).tgReadObject();
    const [ok, failed] = result.messages.map((message) => message.obj as RPCResult);
    expect(ok.body).toEqual(pong);
    expect(failed.body).toBeUndefined();
    expect(failed.error?.errorMessage).toBe("BAD_REQUEST");
});

test("a message that cannot be read does not harm the others", () => {
    const unknown = Buffer.from("78563412", "hex");
    const messages = (new Reader(container([pong.subarray(0, 4), unknown, pong])).tgReadObject() as MessageContainer).messages;
    expect(messages[0].obj).toMatchObject({ message: expect.stringMatching(/No more data/) });
    expect(messages[1].obj).toBeInstanceOf(TypeNotFoundError);
    expect(messages[2].obj).toBeInstanceOf(Api.Pong);
});

test.each([-1, 0, 3, 5, 24])("rejects invalid inner length %i", (length) => {
    const input = container([pong]);
    input.writeInt32LE(length, 20);
    expect(() => new Reader(input).tgReadObject()).toThrow();
});

test.each([-1, 2, 2147483647])("rejects impossible message count %i before decoding", (count) => {
    const reader = new Reader(container([pong], count));
    expect(() => reader.tgReadObject()).toThrow(/length/i);
    expect(reader.tellPosition()).toBe(8);
});

test("plain RPC results exclude bytes after the declared payload", async () => {
    const body = rpc(yes);
    const packet = Buffer.alloc(20 + body.length + 16);
    packet.writeBigInt64LE(1n, 8);
    packet.writeInt32LE(body.length, 16);
    body.copy(packet, 20);
    const connection = { send: async () => {}, recv: async () => packet } as unknown as Connection;
    const result = await new PlainSender(connection, new Logger()).send(new Api.Ping({ pingId: bigInt.one }));
    expect((result as RPCResult).body).toEqual(yes);
});
