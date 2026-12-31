import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { AuthKey } from "../../../teleproto/crypto/AuthKey";
import { KeyExchange } from "../../../teleproto/network/mtproto/keyExchange/KeyExchange";
import type { SessionOptions } from "../../../teleproto/network/session/SessionOptions";
import { FakeServer, knownKey, transportError } from "../fakeServer";
import { answersQuestions, openSession, outcome, pass, question, refusal, refuse, serverWithDeafConnections, settle, stopTheClock, type Setting } from "../openSession";

stopTheClock();

const GAPS = 400;
const TROUBLE_AT = 180;
const TEMPORARY = { isMainSender: false, prefersTemporaryKeys: true };

interface Situation {
    options?: Partial<SessionOptions>;
    setting?: () => Setting;
    /** Happens in the middle, when the session is connected. */
    trouble?: (server: FakeServer) => void;
    /** How long a temporary key lives. */
    expiresIn?: number;
    refusesBindings?: boolean;
    requests?: number;
    gaps?: number;
    /** Whether the session finds its connection within a few seconds after a new start. */
    comesBack?: boolean;
}

const situations: Record<string, Situation> = {
    "with a stored key": {},
    "without a key": { setting: () => ({ authKey: new AuthKey() }) },
    "while a key is made": { setting: () => ({ authKey: new AuthKey(), makesKeys: true }), gaps: 160 },
    "with a temporary key": { options: TEMPORARY },
    "without any key": { options: TEMPORARY, setting: () => ({ authKey: new AuthKey() }) },
    "with a binding that is refused": { options: TEMPORARY, refusesBindings: true, comesBack: false },
    "with a temporary key that is renewed": { options: TEMPORARY, expiresIn: 100 },
    "with a line that is cut": { trouble: (server) => server.drop() },
    "with a key that is refused": { trouble: (server) => server.drop(transportError(-404)) },
    "with too many connections": { trouble: (server) => server.drop(transportError(-429)) },
    "with a thousand requests": { requests: 1500, gaps: 90 },
    "while the program handles an error": { options: { onAttemptFailed: () => new Promise<void>(() => {}) }, setting: () => ({ server: Object.assign(new FakeServer(), { accept: refuse }) }), gaps: 120 },
};

const statuses = new Set<string>();

async function brought(to: number, { options, setting, trouble, expiresIn = 80_000, refusesBindings, requests = 1 }: Situation) {
    const made = setting?.() ?? {};
    if (!made.makesKeys) {
        const exchange = async () => ({ authKey: knownKey(), timeOffset: 0, serverSalt: bigInt(7), expiresAt: Date.now() / 1000 + expiresIn });
        vi.spyOn(KeyExchange.prototype, "run").mockImplementation(exchange);
    }
    const opened = await openSession(options, made);
    const { server, session } = opened;
    server.answer = (request) => (refusesBindings && request instanceof Api.auth.BindTempAuthKey ? refusal(400, "ENCRYPTED_MESSAGE_INVALID") : answersQuestions(request));
    const asked = Array.from({ length: requests }, () => session.send(question()));
    for (const request of asked) request.catch(() => {});
    for (let gap = 0; gap < to; gap++) {
        if (gap % 50 === 49) await pass(1);
        if (gap === TROUBLE_AT) trouble?.(server);
        await undefined;
    }
    statuses.add(session.lifecycle);
    return { ...opened, asked };
}

for (const [name, situation] of Object.entries(situations)) {
    const { gaps = GAPS, comesBack = true } = situation;

    test(`a session ${name} can be stopped in every gap between two tasks and leaves nothing behind`, { timeout: 30_000 }, async () => {
        for (let gap = 0; gap < gaps; gap++) {
            const { server, session, told, connecting, asked } = await brought(gap, situation);
            const stopping = session.disconnect();
            expect([session.lifecycle, server.open, told.slice(-2)], `gap ${gap}`).toEqual(["dead", 0, ["disconnect", "state -1"]]);
            const count = told.length;
            await stopping;
            await settle();
            expect(vi.getTimerCount(), `gap ${gap}`).toBe(0);
            const outcomes = await Promise.all([connecting, ...asked].map(outcome));
            expect(outcomes.filter((result) => !["true", "NearestDc", "Error: Connection attempt cancelled", "Error: Disconnected from dc 2"].includes(result)), `gap ${gap}`).toEqual([]);
            await pass(20_000);
            expect([told.length, session.lifecycle, vi.getTimerCount(), server.open], `later, gap ${gap}`).toEqual([count, "dead", 0, 0]);
        }
    });

    test(`a session ${name} can be connected anew in every gap between two tasks`, { timeout: 30_000 }, async () => {
        for (let gap = 0; gap < gaps; gap += 3) {
            const { server, session } = await brought(gap, situation);
            server.accept = () => {};
            if (gap % 2) void session.disconnect();
            const again = session.connect(server.connection(), true);
            const asked = session.send(question());
            for (const promise of [again, asked]) promise.catch(() => {});
            await pass(5000);
            expect(server.open, `gap ${gap}`).toBeLessThanOrEqual(1);
            if (comesBack) expect([await outcome(again), await outcome(asked)], `gap ${gap}`).toEqual(["true", "NearestDc"]);
            await session.disconnect();
            await settle();
            expect([vi.getTimerCount(), server.open], `gap ${gap}`).toEqual([0, 0]);
        }
    });
}

test("these tests have stopped sessions in every state", () => {
    expect([...statuses].sort()).toEqual(["connected", "connecting", "reconnecting"]);
});

test("a program may stop and connect in one breath, again and again", async () => {
    const { server, session } = await openSession();
    for (let round = 0; round < 60; round++) {
        for (let i = 0; i < round; i++) await undefined;
        const stopping = session.disconnect();
        const connecting = session.connect(server.connection());
        await stopping;
        await pass(17_000);
        expect([await outcome(connecting), server.open]).toEqual(["true", 1]);
    }
});

test("a connection that does not notice its end keeps nothing alive", async () => {
    const { session } = await openSession({}, { server: serverWithDeafConnections() });
    await pass(10);
    await session.disconnect();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
});

test("a session that has never been connected can be stopped, and then takes no requests", async () => {
    const { session } = await openSession();
    await Promise.all([session.disconnect(), session.disconnect()]);
    const late = session.send(question());
    expect(await outcome(late)).toBe("Error: Cannot send help.GetNearestDc: sender for dc 2 is disconnected");
});

test("a hash that is ready only after the end does not move the key exchange on", async () => {
    let release = () => {};
    let isAsked = false;
    const { server, session, dc } = await openSession({}, { authKey: new AuthKey(), makesKeys: true });
    const { findKey } = server.keyServer!;
    const slow = async (offered: bigInt.BigInteger[]) => {
        isAsked = true;
        await new Promise<void>((resolve) => (release = resolve));
        return findKey(offered);
    };
    await session.disconnect();
    Object.assign(dc, { findServerKey: slow });
    void session.connect(server.connection()).catch(() => {});
    while (!isAsked) await pass(1);
    await session.disconnect();
    const { length } = server.keyServer!.packets;
    release();
    for (let i = 0; i < 500; i++) await undefined;
    await pass(20_000);
    expect([server.keyServer!.packets.length - length, vi.getTimerCount()]).toEqual([0, 0]);
});
