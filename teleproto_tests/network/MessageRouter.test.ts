import { test } from "node:test";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { TLMessage } from "../../teleproto/tl/core";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { MessageRouter, type RouterHost } from "../../teleproto/network/mtproto/MessageRouter";

function router() {
    const states: [bigInt.BigInteger, Buffer][] = [];
    const sent: (Api.MsgsStateInfo | Api.MsgResendReq)[] = [];
    const host = {
        ack: () => {},
        sendService: (request: Api.MsgsStateInfo | Api.MsgResendReq) => sent.push(request),
        stateInfo: (reqMsgId: bigInt.BigInteger, info: Buffer) => states.push([reqMsgId, info]),
    } as unknown as RouterHost;
    return { router: new MessageRouter(host), states, sent };
}

const received = (obj: { getBytes(): Buffer }) => new TLMessage(bigInt(7), 0, new Reader(obj.getBytes()).tgReadObject());

test("msgs_state_info status bytes reach the session unchanged", () => {
    const { router: r, states } = router();
    const info = Buffer.from([0xc4, 0xa4, 0x02, 0xe4, 0x80, 0x81]);
    r.route(received(new Api.MsgsStateInfo({ reqMsgId: bigInt(42), info })));
    assert.equal(states.length, 1);
    assert.ok(states[0][0].equals(42));
    assert.deepEqual(states[0][1], info);
});

test("msgs_state_req is answered with one status byte per message", () => {
    const { router: r, sent } = router();
    r.route(received(new Api.MsgsStateReq({ msgIds: [bigInt(1), bigInt(2), bigInt(3)] })));
    assert.equal(sent.length, 1);
    assert.equal(
        sent[0].getBytes().toString("hex"),
        "7db5de04" + "0700000000000000" + "03010101"
    );
});
