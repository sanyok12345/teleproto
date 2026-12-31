import { expect, test, vi } from "vitest";
import { SessionSlot, SlotRemovedError } from "../../../../teleproto/network";
import type { SenderSlotOptions } from "../../../../teleproto/network/dc/pool/SessionSlot";
import type { MTProtoSession } from "../../../../teleproto/network/session/MTProtoSession";
import { RequestState } from "../../../../teleproto/network/session/requests/RequestState";
import { question } from "../telegram";

function slotWith(prepare: SenderSlotOptions["prepare"] = async () => {}) {
    const session = {
        lifecycle: "disconnected",
        connect: vi.fn(async () => Boolean((session.lifecycle = "connected"))),
        disconnect: vi.fn(async (_reason?: Error) => void (session.lifecycle = "dead")),
        restartSession: vi.fn(),
        addStateToQueue: vi.fn((state: RequestState) => state.resolve("answer")),
        cancelRequest: vi.fn((state: RequestState, reason: unknown) => ((state.cancelled = true), state.reject(reason))),
    };
    const options = { dcId: 4, session: session as unknown as MTProtoSession, route: undefined as never, prepare };
    return { slot: new SessionSlot(options), session };
}

const request = () => new RequestState(question());

test("a slot is busy with every request from the moment it gets it until the answer", async () => {
    const { slot, session } = slotWith();
    session.addStateToQueue.mockImplementation(() => {});
    const states = [request(), request()];
    for (const state of states) slot.addStateToQueue(state);
    expect([slot.load, slot.state]).toEqual([2, "idle"]);
    await vi.waitFor(() => expect(session.addStateToQueue).toHaveBeenCalledTimes(2));
    expect(slot.state).toBe("ready");
    states[0].resolve("answer");
    states[1].reject(new Error("refused"));
    await vi.waitFor(() => expect(slot.load).toBe(0));
});

test("a lease counts once, however often it is given back", () => {
    const { slot } = slotWith();
    const [first, second] = [slot.lease(), slot.lease()];
    first.release();
    first.release();
    expect([slot.load, first.sender === slot.sender]).toEqual([1, true]);
    second.release();
    slot.leave();
    expect(slot.load).toBe(0);
});

test("requests that come together prepare the session once, a failed preparation is told to all of them", async () => {
    const prepare = vi.fn(async () => {});
    const { slot, session } = slotWith(prepare);
    prepare.mockRejectedValueOnce(new Error("no login"));
    const refused = [request(), request()];
    for (const state of refused) slot.addStateToQueue(state);
    expect(await Promise.allSettled(refused.map(({ promise }) => promise))).toEqual(Array(2).fill(expect.objectContaining({ status: "rejected" })));
    expect([prepare.mock.calls.length, session.connect.mock.calls.length]).toEqual([1, 0]);
    const next = request();
    slot.addStateToQueue(next);
    expect([await next.promise, prepare.mock.calls.length]).toEqual(["answer", 2]);
});

test("a request cancelled while the session is prepared never reaches it", async () => {
    let isReady!: () => void;
    const { slot, session } = slotWith(() => new Promise((resolve) => (isReady = resolve)));
    const state = request();
    slot.addStateToQueue(state);
    slot.cancelRequest(state, new Error("enough"));
    isReady();
    await expect(state.promise).rejects.toThrow("enough");
    expect([session.connect.mock.calls.length, session.addStateToQueue.mock.calls.length, slot.load]).toEqual([0, 0, 0]);
});

test("a removed slot ends what it is waiting for, takes nothing any more and says why", async () => {
    const { slot, session } = slotWith(() => new Promise(() => {}));
    const reasons: string[] = [];
    slot.onDeath(() => {
        throw new Error("a careless listener");
    });
    slot.onDeath((reason) => reasons.push(reason));
    slot.onDeath((reason) => reasons.push(`ignored ${reason}`))();
    const waiting = slot.ensureConnected();
    await slot.markDead("pool-closed");
    await slot.markDead("manual");
    await expect(waiting).rejects.toThrow(SlotRemovedError);
    await expect(waiting).rejects.toMatchObject({ reason: "pool-closed" });
    await expect(slot.ensureConnected()).rejects.toThrow("sender slot removed: pool-closed");
    expect(() => slot.open()).toThrow(SlotRemovedError);
    slot.onDeath((reason) => reasons.push(`late ${reason}`));
    expect([slot.state, reasons, session.disconnect.mock.calls, session.connect.mock.calls]).toEqual(["dead", ["pool-closed", "late pool-closed"], [[undefined]], []]);
});

test("a slot removed at any moment opens no session and answers everyone who waits for it", async () => {
    for (let moment = 0; moment < 20; moment++) {
        const { slot, session } = slotWith();
        const state = request();
        slot.addStateToQueue(state);
        const outcomes = Promise.allSettled([state.promise, slot.ensureConnected()]);
        for (let i = 0; i < moment; i++) await undefined;
        const attempts = session.connect.mock.calls.length;
        await slot.markDead("manual");
        for (const outcome of await outcomes) expect(outcome.status === "fulfilled" || outcome.reason instanceof SlotRemovedError).toBe(true);
        expect([session.connect.mock.calls.length, session.lifecycle, slot.load]).toEqual([attempts, "dead", 0]);
    }
});

test("a connection that ends with its slot is reported as the end of the slot, another failure as itself", async () => {
    const { slot, session } = slotWith();
    session.connect.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(slot.ensureConnected()).rejects.toThrow("ECONNREFUSED");
    let fail!: (error: Error) => void;
    session.connect.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const connecting = slot.ensureConnected();
    await vi.waitFor(() => expect(session.connect).toHaveBeenCalledTimes(2));
    const replaced = new Error("another session takes over");
    await slot.markDead("manual", replaced);
    fail(new Error("Connection attempt cancelled"));
    await expect(connecting).rejects.toBe(replaced);
    expect(session.disconnect).toHaveBeenCalledExactlyOnceWith(replaced);
});

test("a renewed slot starts its session anew if it is busy and ends it if not", () => {
    const { slot, session } = slotWith();
    slot.renew();
    expect([session.restartSession.mock.calls.length, session.disconnect.mock.calls.length]).toEqual([0, 1]);
    slot.enter();
    slot.renew();
    expect([session.restartSession.mock.calls.length, session.disconnect.mock.calls.length]).toEqual([1, 1]);
});
