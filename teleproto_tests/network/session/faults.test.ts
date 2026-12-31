import { afterAll, beforeAll, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { MessageIds } from "../../../teleproto/network/mtproto/clock/MessageIds";
import { SaltPool } from "../../../teleproto/network/mtproto/clock/SaltPool";
import { MessageRouter } from "../../../teleproto/network/mtproto/incoming/MessageRouter";
import { RpcAnswers } from "../../../teleproto/network/mtproto/incoming/RpcAnswers";
import { ServiceMessages } from "../../../teleproto/network/mtproto/incoming/ServiceMessages";
import { KeyExchange } from "../../../teleproto/network/mtproto/keyExchange/KeyExchange";
import { Acknowledgements } from "../../../teleproto/network/mtproto/packet/Acknowledgements";
import { PacketBuilder } from "../../../teleproto/network/mtproto/packet/PacketBuilder";
import { PacketCheck } from "../../../teleproto/network/mtproto/packet/PacketCheck";
import { PacketCipher } from "../../../teleproto/network/mtproto/packet/PacketCipher";
import { AttemptLimits } from "../../../teleproto/network/session/connecting/AttemptLimits";
import { ConnectionLoop } from "../../../teleproto/network/session/connecting/ConnectionLoop";
import { Dialer } from "../../../teleproto/network/session/connecting/Dialer";
import { GiveUp } from "../../../teleproto/network/session/connecting/GiveUp";
import { KeyMaker } from "../../../teleproto/network/session/keys/KeyMaker";
import { KeyOpening } from "../../../teleproto/network/session/keys/KeyOpening";
import { KeyTrust } from "../../../teleproto/network/session/keys/KeyTrust";
import { RefusedLogin } from "../../../teleproto/network/session/keys/RefusedLogin";
import { SessionKeys } from "../../../teleproto/network/session/keys/SessionKeys";
import { WorkingKey } from "../../../teleproto/network/session/keys/WorkingKey";
import { Activity } from "../../../teleproto/network/session/link/Activity";
import { Heartbeat } from "../../../teleproto/network/session/link/Heartbeat";
import { LinkReader } from "../../../teleproto/network/session/link/LinkReader";
import { LinkWriter } from "../../../teleproto/network/session/link/LinkWriter";
import { ServerNotices } from "../../../teleproto/network/session/link/ServerNotices";
import { SessionLink } from "../../../teleproto/network/session/link/SessionLink";
import { DeliveryCheck } from "../../../teleproto/network/session/requests/DeliveryCheck";
import { RequestBook } from "../../../teleproto/network/session/requests/RequestBook";
import { RequestState } from "../../../teleproto/network/session/requests/RequestState";
import { Unanswered } from "../../../teleproto/network/session/requests/Unanswered";
import { knownKey, rpcResult, transportError } from "../fakeServer";
import { answersQuestions, openSession, outcome, pass, question, refusal, serverWithDeafConnections, stopTheClock } from "../openSession";

stopTheClock();

const steps: [{ prototype: object; name: string }, string[]][] = [
    [MessageIds, ["next", "sequence"]],
    [SaltPool, ["current", "isValid", "needsMore", "replace", "refill"]],
    [MessageRouter, ["route"]],
    [RpcAnswers, ["handle"]],
    [ServiceMessages, ["handle"]],
    [KeyExchange, ["run"]],
    [Acknowledgements, ["add", "hurry", "write"]],
    [PacketBuilder, ["add", "build"]],
    [PacketCheck, ["accept", "acceptUpdate"]],
    [PacketCipher, ["allocate", "seal", "open"]],
    [AttemptLimits, ["pause", "attempt", "connected", "setNeeded", "flooded"]],
    [ConnectionLoop, ["serve", "follow", "settle", "connected", "lookAfter", "packing"]],
    [Dialer, ["dial", "keep", "drop", "blame", "proceed", "start", "attempt", "open"]],
    [GiveUp, ["connected", "answered", "connectionLost"]],
    [KeyMaker, ["makeMissing", "renewAgeing", "make"]],
    [KeyOpening, ["ask", "finish", "bound"]],
    [KeyTrust, ["worked", "judge"]],
    [RefusedLogin, ["keyRefused", "accepted"]],
    [SessionKeys, ["activate", "adopt", "missing", "isAgeing", "worked", "bound", "refused"]],
    [WorkingKey, ["needsHeader", "answered"]],
    [Activity, ["pace", "nextLookAt"]],
    [Heartbeat, ["mayPing", "asked", "pinged", "packetArrived", "bytesArrived", "setPace"]],
    [LinkReader, ["receive", "takeAnswered", "onSuccess"]],
    [LinkWriter, ["write", "admitRequests", "dueAt", "compose", "flush"]],
    [ServerNotices, ["onPong", "onConfirmed"]],
    [SessionLink, ["start", "judgeSilence", "schedule", "takeIn", "receive"]],
    [DeliveryCheck, ["write", "ask", "takeAsked"]],
    [RequestBook, ["next", "holdBack", "idsBefore", "sent", "takeAnswered", "connectionLost", "takeUnwanted", "ask", "confirmed"]],
    [RequestState, ["body"]],
    [Unanswered, ["add", "take"]],
];

const FAULTS = 10;

const { run } = KeyExchange.prototype;
beforeAll(() => void (KeyExchange.prototype.run = async () => ({ authKey: knownKey(), timeOffset: 0, serverSalt: bigInt(7), expiresAt: Date.now() / 1000 + 80_000 })));
afterAll(() => void (KeyExchange.prototype.run = run));

/** A life with everything in it: updates, receipts, a wrong salt, lost lines, too many connections and a key that is refused. */
async function live(spoil: () => { mockRestore(): void }) {
    const { server, session } = await openSession({}, { server: serverWithDeafConnections() });
    let bindings = 0;
    const answer = (request: unknown) => (request instanceof Api.auth.BindTempAuthKey && !bindings++ ? refusal(400, "ENCRYPTED_MESSAGE_INVALID") : answersQuestions(request));
    const asked: Promise<unknown>[] = [];
    const ask = (count: number) => {
        for (let i = 0; i < count; i++) asked.push(session.send(question()));
        for (const request of asked) request.catch(() => {});
    };
    await pass(5);
    const spoiled = spoil();
    ask(1);
    await pass(5);
    server.answer = () => undefined;
    ask(30);
    await pass(5);
    const [first, second] = server.requests.slice(-30).map(({ msgId }) => msgId);
    server.push(new Api.UpdatesTooLong().getBytes());
    server.push(rpcResult(server.nextId(), refusal(400, "MSG_ID_INVALID").getBytes()));
    server.tell(new Api.MsgsAck({ msgIds: [first] }));
    server.tell(new Api.BadServerSalt({ badMsgId: second, badMsgSeqno: 1, errorCode: 48, newServerSalt: bigInt(9) }));
    await pass(5);
    server.answer = answer;
    server.drop();
    ask(1);
    await pass(5000);
    server.answer = () => undefined;
    ask(1);
    await pass(5);
    server.answer = answer;
    server.drop(transportError(-429));
    await pass(20_000);
    server.drop(transportError(-404));
    ask(1);
    await pass(120_000);
    const outcomes = await Promise.all(asked.map(outcome));
    spoiled.mockRestore();
    await session.disconnect();
    return outcomes;
}

for (const [owner, methods] of steps) {
    test.each(methods)(`a fault in ${owner.name}.%s leaves no request waiting and nothing open`, async (method) => {
        const target = owner.prototype as Record<string, (...args: unknown[]) => unknown>;
        for (let at = 1; at <= FAULTS; at++) {
            let calls = 0;
            const outcomes = await live(() => {
                const real = target[method];
                return vi.spyOn(target, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
                    if (++calls === at) throw new Error("a fault");
                    return real.apply(this, args);
                });
            });
            expect(outcomes.filter((result) => result === "waits"), `fault ${at}`).toEqual([]);
            if (at === 1) expect(calls, "a step that is never made proves nothing").toBeGreaterThan(0);
            if (calls < at) break;
        }
    });
}
