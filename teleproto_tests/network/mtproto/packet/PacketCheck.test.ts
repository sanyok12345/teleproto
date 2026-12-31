import { expect, test } from "vitest";
import { ServerClock } from "../../../../teleproto/network/mtproto/clock/ServerClock";
import { LinkFault } from "../../../../teleproto/network/mtproto/LinkFault";
import { PacketCheck } from "../../../../teleproto/network/mtproto/packet/PacketCheck";

const NOW = 1_700_000_000;
const SESSION = 9n;

const id = (seconds: number, low = 1) => (BigInt(NOW + seconds) << 32n) + BigInt(low);

function check(isStrict = true) {
    const clock = new ServerClock();
    const packets = new PacketCheck(clock, isStrict);
    const accept = (msgId: bigint, sessionId = SESSION) => packets.accept({ sessionId, msgId, seqNo: 1, body: Buffer.alloc(0) }, SESSION, 0);
    return { clock, packets, accept };
}

function faultOf(act: () => unknown): LinkFault {
    try {
        act();
    } catch (error) {
        if (error instanceof LinkFault) return error;
    }
    throw new Error("There was no fault");
}

test("a packet is accepted once", () => {
    const { accept } = check();
    expect([accept(id(0)), accept(id(0)), accept(id(0, 5)), accept(id(-10))]).toEqual([true, false, true, true]);
});

test.each([
    ["of another session", () => check().accept(id(0), 8n), "wrong session ID"],
    ["with an even ID", () => check().accept(id(0, 2)), "even msg_id"],
    ["that is more than 300 seconds old", () => (({ accept }) => (accept(id(0)), accept(id(-301))))(check()), "too old"],
])("a packet %s costs the connection, not the session", (_kind, act, message) => {
    const fault = faultOf(act);
    expect([fault.message, fault.endsSession, fault.sparesAddress]).toEqual([expect.stringContaining(message), false, false]);
});

test("the age is counted by the clock of the server, which the packet itself may move forward", () => {
    const { accept, clock } = check();
    expect([accept(id(-100_000)), accept(id(-100_299)), accept(id(500)), clock.at(0) - NOW]).toEqual([true, true, true, 500]);
});

test("a packet that is older than all the known ones ends the session", () => {
    const { accept } = check();
    for (let i = 0; i < 1000; i++) accept(id(0, 4 * i + 5));
    const fault = faultOf(() => accept(id(0, 1)));
    expect([fault.endsSession, fault.sparesAddress]).toEqual([true, true]);
});

test("an update is accepted once, whatever packet it comes in, and one that is too old ends the session", () => {
    const { packets } = check();
    expect([5n, 5n, 1n].map((msgId) => packets.acceptUpdate(msgId))).toEqual([true, false, true]);
    for (let i = 0; i < 1000; i++) packets.acceptUpdate(BigInt(4 * i + 9));
    expect(faultOf(() => packets.acceptUpdate(0n)).endsSession).toBe(true);
});

test("a program that turned the checks off gets everything", () => {
    const { accept } = check(false);
    for (const [msgId, sessionId] of [[id(0), 8n], [id(0), 8n], [id(0, 2), SESSION], [id(-1000), SESSION]]) expect(accept(msgId, sessionId)).toBe(true);
});

test("a new session knows no packets and no updates", () => {
    const { packets, accept } = check();
    accept(id(0));
    packets.acceptUpdate(5n);
    packets.reset();
    expect([accept(id(0)), packets.acceptUpdate(5n)]).toEqual([true, true]);
});
