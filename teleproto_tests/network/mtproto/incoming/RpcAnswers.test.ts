import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { FloodWaitError, TypeNotFoundError } from "../../../../teleproto/errors";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import { RpcAnswers, type OpenRequest } from "../../../../teleproto/network/mtproto/incoming/RpcAnswers";
import { LinkFault } from "../../../../teleproto/network/mtproto/LinkFault";
import { Acknowledgements } from "../../../../teleproto/network/mtproto/packet/Acknowledgements";
import { Reader } from "../../../../teleproto/tl/binary/Reader";
import { GZIPPacked, RPCResult } from "../../../../teleproto/tl/core";
import { rpcResult } from "../../fakeServer";

const NOW = 1_700_000_000;
const READ_AT = 7;
const nearest = new Api.NearestDc({ country: "NL", thisDc: 2, nearestDc: 2 });

function answers() {
    const open = { request: new Api.help.GetNearestDc(), resolve: vi.fn(), reject: vi.fn() };
    const requests = new Map<bigint, OpenRequest>([[4n, open]]);
    const target = {
        takeAnswered: (msgId: bigint) => {
            const request = requests.get(msgId);
            requests.delete(msgId);
            return request;
        },
        wasCancelled: () => false,
        onSuccess: vi.fn(),
        onError: vi.fn(),
    };
    const acks = new Acknowledgements();
    const clock = new ServerClock();
    clock.observe(NOW, READ_AT);
    const read = new RpcAnswers(target, acks, clock);
    const handle = (body: Buffer, questionId = 4n, msgId = BigInt(NOW) << 32n) => read.handle(new Reader(rpcResult(bigInt(questionId), body)).tgReadObject() as RPCResult, msgId, READ_AT);
    return { open, target, acks, clock, handle };
}

test("the answer goes to the request, plain or compressed, and the target hears of the success", () => {
    for (const body of [nearest.getBytes(), new GZIPPacked(nearest.getBytes()).toBytes()]) {
        const { open, target, handle } = answers();
        handle(body);
        const [answer] = open.resolve.mock.calls[0];
        expect([answer.className, target.onSuccess.mock.calls]).toEqual(["NearestDc", [[answer, READ_AT]]]);
    }
});

test("an error is given to the target with its own class", () => {
    const { open, target, handle } = answers();
    handle(new Api.RpcError({ errorCode: 420, errorMessage: "FLOOD_WAIT_5" }).getBytes());
    const [request, error] = target.onError.mock.calls[0];
    expect([request, error instanceof FloodWaitError, error.seconds, open.reject.mock.calls]).toEqual([open, true, 5, []]);
});

test("an answer that cannot be read fails its request only", () => {
    for (const [body, kind] of [[Buffer.from("78563412", "hex"), TypeNotFoundError], [Buffer.alloc(0), Error], [nearest.getBytes().subarray(0, 8), Error]] as const) {
        const { open, target, handle } = answers();
        if (body.length) handle(body);
        else new RpcAnswers(target, new Acknowledgements(), new ServerClock()).handle(new RPCResult(bigInt(4)), 1n, READ_AT);
        expect(open.reject.mock.calls[0][0]).toBeInstanceOf(kind);
        expect(target.onSuccess.mock.calls).toEqual([[undefined, READ_AT]]);
    }
});

test("an answer without a question costs the connection", () => {
    const { handle } = answers();
    expect(() => handle(nearest.getBytes(), 0n)).toThrow(LinkFault);
});

test("an answer much older than its question sets the clock back", () => {
    const { clock, handle } = answers();
    const question = BigInt(NOW) << 32n;
    handle(nearest.getBytes(), question, BigInt(NOW - 15) << 32n);
    expect(clock.at(READ_AT)).toBeCloseTo(NOW, 3);
    handle(nearest.getBytes(), question, BigInt(NOW - 16) << 32n);
    expect(clock.at(READ_AT)).toBeCloseTo(NOW - 16, 3);
});

test("an error that comes too late hurries the receipts, any other late answer does not", () => {
    const { acks, handle } = answers();
    acks.add(1n, 0);
    handle(nearest.getBytes(), 8n);
    expect(acks.dueAt).toBe(30_000);
    handle(new Api.RpcError({ errorCode: 400, errorMessage: "MSG_ID_INVALID" }).getBytes(), 8n);
    expect(acks.dueAt).toBe(READ_AT);
});

test("more than 256 KB of large answers that nobody waits for cost the connection, not the address", () => {
    const { handle } = answers();
    const send = (size: number) => handle(Buffer.concat([Buffer.from("78563412", "hex"), Buffer.alloc(size)]), 8n);
    for (let i = 0; i < 100; i++) send(16_000);
    send(130_000);
    send(130_000);
    expect(() => send(130_000)).toThrow(expect.objectContaining({ sparesAddress: true, endsSession: false }));
});
