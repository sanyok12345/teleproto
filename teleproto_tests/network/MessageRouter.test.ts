import { test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { GZIPPacked, MessageContainer, RPCResult, TLMessage } from "../../teleproto/tl/core";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Logger } from "../../teleproto/extensions/Logger";
import { MessageRouter, type RouterHost } from "../../teleproto/network/mtproto/MessageRouter";
import { PendingRequests } from "../../teleproto/network/mtproto/PendingRequests";
import { RequestState } from "../../teleproto/network/mtproto/RequestState";
import { SessionState } from "../../teleproto/network/mtproto/SessionState";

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

function listener() {
    const heard = { acks: [] as number[], updates: 0, unreadable: 0, requeued: 0, hasTempKey: false };
    const known = new Set<string>();
    const pending = new Map<string, RequestState>();
    const host = {
        log: new Logger("none" as never),
        state: { isNewUpdate: (id: bigInt.BigInteger) => !known.has(`${id}`) && !!known.add(`${id}`) },
        pending: { take: (id: bigInt.BigInteger) => pending.get(`${id}`) },
        ack: (id: bigInt.BigInteger) => heard.acks.push(id.toJSNumber()),
        update: () => heard.updates++,
        unreadable: () => heard.unreadable++,
        requeue: () => heard.requeued++,
        requireInit() {},
        authLost() {},
        tempKeyRejected: () => heard.hasTempKey,
    } as unknown as RouterHost;
    const refuse = async (errorCode: number, errorMessage: string, times: number) => {
        const state = new RequestState(new Api.help.GetConfig());
        pending.set("7", state);
        const error = new Api.RpcError({ errorCode, errorMessage });
        for (let i = 0; i < times; i++) new MessageRouter(host).route(new TLMessage(bigInt(1), 1, new RPCResult(bigInt(7), undefined, error)));
        return Promise.race([state.promise.catch((reason) => reason.errorMessage), new Promise((resolve) => setImmediate(resolve, "waits"))]);
    };
    return { heard, refuse, route: (message: TLMessage) => new MessageRouter(host).route(message) };
}

const update = new Api.UpdatesTooLong();

test("only messages that ask for it are acknowledged, and once", () => {
    const { heard, route } = listener();
    route(new TLMessage(bigInt(9), 0, new MessageContainer([new TLMessage(bigInt(5), 1, update), new TLMessage(bigInt(6), 2, new Api.MsgsAllInfo({ msgIds: [], info: Buffer.alloc(0) }))])));
    route(new TLMessage(bigInt(7), 1, new GZIPPacked(update.getBytes())));
    assert.deepEqual(heard.acks, [5, 7]);
});

test("an update is handled once, alone or in a container", () => {
    const { heard, route } = listener();
    const message = new TLMessage(bigInt(5), 1, update);
    route(message);
    route(new TLMessage(bigInt(9), 0, new MessageContainer([message, message])));
    route(new TLMessage(bigInt(13), 1, update));
    assert.deepEqual([heard.updates, heard.acks], [2, [5, 5, 5, 13]]);
});

test("a message that cannot be read is acknowledged and reported", () => {
    const { heard, route } = listener();
    route(new TLMessage(bigInt(5), 1, new Error("damaged")));
    route(new TLMessage(bigInt(7), 1, new GZIPPacked(Buffer.from("78563412", "hex"))));
    assert.deepEqual([heard.unreadable, heard.acks, heard.updates], [2, [5, 7], 0]);
});

test("a key that is not temporary is not replaced because of its request", async () => {
    const { heard, refuse } = listener();
    assert.equal(await refuse(401, "AUTH_KEY_PERM_EMPTY", 1), "AUTH_KEY_PERM_EMPTY");
    heard.hasTempKey = true;
    assert.equal(await refuse(401, "AUTH_KEY_PERM_EMPTY", 1), "waits");
    assert.equal(heard.requeued, 1);
});

test("a request whose init header is refused again and again is given back", async () => {
    const { heard, refuse } = listener();
    for (const message of ["CONNECTION_NOT_INITED", "CONNECTION_LAYER_INVALID"]) {
        heard.requeued = 0;
        assert.deepEqual([await refuse(400, message, 99), heard.requeued], ["waits", 99]);
        assert.deepEqual([await refuse(400, message, 100), heard.requeued], [message, 198]);
    }
});

test("the binding of a temporary key is not repeated under a refused message ID", () => {
    const handled: string[] = [];
    const answerTo = (errorCode: number, forcedMsgId?: bigInt.BigInteger) => {
        const state = Object.assign(new RequestState(new Api.help.GetConfig()), { forcedMsgId });
        const host = {
            log: new Logger("none" as never),
            state: { updateTimeOffset() {} },
            pending: { takeMessage: () => [state] },
            ack() {},
            requeue: () => handled.push("again"),
            restartSession: () => handled.push("new session"),
            tempKeyRejected: () => handled.push("new key"),
        } as unknown as RouterHost;
        new MessageRouter(host).route(new TLMessage(bigInt(1), 1, new Api.BadMsgNotification({ badMsgId: bigInt(4), badMsgSeqno: 1, errorCode })));
    };
    for (const code of [16, 17]) answerTo(code, bigInt(4));
    assert.deepEqual(handled.splice(0), ["new key", "new key"]);
    for (const code of [16, 17]) answerTo(code);
    assert.deepEqual(handled, ["again", "again", "new session"]);
});

test("notices about a wrong time neither repeat a message ID nor restart a session twice", () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const state = new SessionState(undefined, new Logger("none" as never));
    const pending = new PendingRequests();
    const sent = () => {
        const request = Object.assign(new RequestState(new Api.help.GetConfig()), { msgId: state.newMsgId() });
        pending.add(request);
        return request.msgId;
    };
    let restarts = 0;
    const host = { log: new Logger("none" as never), state, pending, ack() {}, requeue() {}, restartSession: () => restarts++ } as unknown as RouterHost;
    const refuse = (badMsgId: bigInt.BigInteger, errorCode: number) => {
        const serverMsgId = bigInt(1_800_000_000).shiftLeft(32).add(1);
        new MessageRouter(host).route(new TLMessage(serverMsgId, 0, new Api.BadMsgNotification({ badMsgId, badMsgSeqno: 1, errorCode })));
    };
    const [first, second] = [sent(), sent()];
    refuse(first, 16);
    const third = sent();
    refuse(second, 16);
    const fourth = sent();
    assert.equal(new Set([first, second, third, fourth].map(String)).size, 4);
    refuse(third, 17);
    refuse(third, 17);
    assert.equal(restarts, 1);
    vi.useRealTimers();
});
