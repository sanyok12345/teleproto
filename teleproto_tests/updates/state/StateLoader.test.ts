import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../../teleproto/tl";
import { channel, message, newMessage, serverState, short } from "../objects";
import { fakeClient, ids } from "../running";

afterEach(() => void vi.useRealTimers());

const reset = () => new Api.UpdatePtsChanged();

test("a state request without an answer is repeated, and what came meanwhile is delivered", async () => {
    let calls = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(() => undefined, undefined, 0, () => (++calls === 1 ? new Promise(() => {}) : serverState(101)));
    fake.manager.start();
    fake.manager.onUpdates(short(new Api.UpdateNewMessage({ message: message(1, new Api.PeerUser({ userId: bigInt(1) })), pts: 101, ptsCount: 1 })));
    await vi.advanceTimersByTimeAsync(120_999);
    assert.equal(calls, 1);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(calls, 2);
    assert.deepEqual(ids(fake.delivered), [1]);
    assert.equal(fake.manager.state?.pts, 101);
});

test("the state is not asked for again while the user is signing in", async () => {
    vi.useFakeTimers();
    const refusal = Object.assign(new Error("2FA is enabled"), { code: 401, errorMessage: "SESSION_PASSWORD_NEEDED" });
    const states: (() => unknown)[] = [
        () => {
            throw refusal;
        },
        () => serverState(),
    ];
    const fake = fakeClient(() => undefined, undefined, 0, () => states.shift()!());
    fake.manager.start();
    await fake.manager.ensureState();
    await vi.advanceTimersByTimeAsync(120_000);
    assert.equal(states.length, 1);
    await fake.manager.catchUp();
    assert.equal(fake.manager.state?.pts, 100);
    fake.manager.stop();
});

const refused = (seconds?: number) => {
    throw Object.assign(new Error("refused"), { seconds });
};

function asking(answer: (attempt: number) => unknown) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 0 });
    const askedAt: number[] = [];
    const fake = fakeClient(() => undefined, undefined, 0, () => answer(askedAt.push(Date.now() / 1000)));
    fake.manager.start();
    return { ...fake, askedAt };
}

test("a refused state request is repeated with growing pauses, from a second again after an answer", async () => {
    const { manager, askedAt } = asking((attempt) => (attempt === 7 ? serverState() : refused()));
    void manager.ensureState();
    await vi.advanceTimersByTimeAsync(70_000);
    assert.deepEqual([askedAt, manager.state?.pts], [[0, 1, 3, 7, 15, 31, 63], 100]);
    manager.receive(short(reset()));
    await vi.advanceTimersByTimeAsync(4000);
    assert.deepEqual(askedAt.slice(7), [70, 71, 73]);
    manager.stop();
    assert.equal(vi.getTimerCount(), 0);
});

test("updates that wait for the state do not ask for it earlier", async () => {
    const { manager, askedAt } = asking((attempt) => refused(attempt === 5 ? 300 : undefined));
    const receive = async (seconds: number) => {
        for (let i = 0; i < seconds * 10; i++) {
            manager.onUpdates(short(new Api.UpdateNewMessage({ message: message(1, channel(1)), pts: 101, ptsCount: 1 })));
            await vi.advanceTimersByTimeAsync(100);
        }
    };
    await receive(15);
    assert.deepEqual(askedAt, [0, 1, 3, 7, 15]);
    await receive(320);
    assert.deepEqual(askedAt.slice(5), [315]);
    manager.stop();
    assert.equal(vi.getTimerCount(), 0);
});

test("a typing update does not cancel the next request for the state", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const fake = fakeClient(() => undefined, undefined, 0, () => {
        if (++asked === 1) throw new Error("refused");
        return serverState();
    });
    fake.manager.start();
    await fake.manager.ensureState();
    fake.manager.onUpdates(short(new Api.UpdateUserTyping({ userId: bigInt(1), action: new Api.SendMessageTypingAction() })));
    await vi.advanceTimersByTimeAsync(5000);
    assert.deepEqual([asked, fake.manager.state?.pts], [2, 100]);
    fake.manager.stop();
});

test("a storage that fails without saying why is asked again", async () => {
    vi.useFakeTimers();
    const fake = fakeClient(() => undefined);
    vi.spyOn(fake.client.session, "getUpdateState").mockImplementationOnce(() => {
        throw undefined;
    });
    fake.manager.start();
    await fake.manager.ensureState();
    await vi.advanceTimersByTimeAsync(5000);
    assert.equal(fake.manager.state?.pts, 100);
    fake.manager.stop();
});

test("a position the server gave up is read anew", async () => {
    let current = 100;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_000_000 });
    const fake = fakeClient(() => undefined, undefined, 0, () => serverState(current));
    fake.manager.start();
    await fake.manager.ensureState();
    current = 2;
    fake.manager.receive(short(reset()));
    await vi.advanceTimersByTimeAsync(10);
    fake.manager.receive(short(newMessage(3, 3)));
    await vi.advanceTimersByTimeAsync(10);
    assert.deepEqual([fake.manager.state?.pts, ids(fake.delivered)], [3, [3]]);
});
