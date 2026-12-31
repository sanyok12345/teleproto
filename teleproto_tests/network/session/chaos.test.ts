import { afterAll, beforeAll, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { AuthKey } from "../../../teleproto/crypto/AuthKey";
import { ProxyRejectedError } from "../../../teleproto/errors";
import { RequestState } from "../../../teleproto/network/session/requests/RequestState";
import { KeyExchange } from "../../../teleproto/network/mtproto/keyExchange/KeyExchange";
import { FakeServer, knownKey, transportError, yes } from "../fakeServer";
import { message, nearest, openSession, outcome, pass, question, refusal, settle, stopTheClock } from "../openSession";

stopTheClock();

/** More runs find more: RUNS=5000 SEED=7 npx vitest run chaos */
const RUNS = Number(process.env.RUNS ?? 600);
const SEED = Number(process.env.SEED ?? 1);

function randomNumbers(run: number) {
    let seed = SEED * 10_000 + run + 1;
    return (max: number) => (seed = (seed * 48271) % 2147483647) % max;
}

type Random = ReturnType<typeof randomNumbers>;

const oneOf = <T>(random: Random, ...values: T[]) => values[random(values.length)];
const trouble = (random: Random) => oneOf(random, new Error("cut"), transportError(-404), transportError(-429));

/** Changes with every run: whether an exchange takes time, and whether it ends at all. */
let exchangeMs = () => 0;
const { run: exchange } = KeyExchange.prototype;
beforeAll(() => {
    KeyExchange.prototype.run = async (_sender, signal) => {
        const ms = exchangeMs();
        await new Promise<void>((resolve, reject) => {
            const timer = ms === Infinity ? undefined : setTimeout(resolve, ms);
            signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
            if (ms === Infinity) setTimeout(() => reject(new Error("no answer")), 10_000).unref();
        });
        return { authKey: knownKey(), timeOffset: 0, serverSalt: bigInt(ms), expiresAt: Date.now() / 1000 + 4000 + 10 * ms };
    };
});
afterAll(() => void (KeyExchange.prototype.run = exchange));

const answersEverything = (request: unknown) => (request instanceof Api.auth.BindTempAuthKey ? yes : request instanceof Api.help.GetNearestDc || request instanceof Api.messages.SendMessage ? nearest() : undefined);

test("a session that is stopped after any trouble leaves nothing behind and connects again", { timeout: 50_000 }, async () => {
    const statuses = new Set<string>();
    for (let run = 0; run < RUNS; run++) {
        const random = randomNumbers(run);
        const pauses = new Set<object>();
        const later = (ms: number) =>
            new Promise<void>((resolve) => {
                const timer = setTimeout(() => (pauses.delete(timer), resolve()), ms);
                pauses.add(timer);
            });
        exchangeMs = () => (random(6) ? random(300) : Infinity);
        const server = new FakeServer();
        server.accept = async () => {
            if (!random(3)) await later(random(4000));
            if (!random(8)) throw random(3) ? new Error("refused") : new ProxyRejectedError("407");
        };
        const { session, told } = await openSession(
            {
                isMainSender: random(2) === 0,
                prefersTemporaryKeys: random(3) === 0,
                retries: random(3) ? Infinity : random(4),
                reconnectRetries: random(3) ? Infinity : random(4),
                autoReconnect: random(6) > 0,
                authKeyCallback: async () => void (random(3) || (await later(random(500)))),
                onAttemptFailed: async () => void (random(4) || (await new Promise(() => {}))),
            },
            { server, authKey: random(4) ? knownKey() : new AuthKey() }
        );
        server.answer = (request) => {
            if (request instanceof Api.auth.BindTempAuthKey) return random(4) ? yes : refusal(400, oneOf(random, "ENCRYPTED_MESSAGE_INVALID", "OTHER"));
            if (!random(5)) return undefined;
            if (!random(9)) return refusal(oneOf(random, 400, 401, 500), oneOf(random, "AUTH_KEY_UNREGISTERED", "AUTH_KEY_PERM_EMPTY", "CONNECTION_NOT_INITED"));
            return answersEverything(request);
        };
        const asked: Promise<unknown>[] = [];
        for (let step = random(12); step >= 0; step--) {
            const action = random(8);
            if (action < 3) asked.push(session.send(question()));
            else if (action === 3) server.drop(trouble(random));
            else if (action === 4) server.isSilent = !server.isSilent;
            else if (action === 5) session.reconnect();
            else await pass(random(action === 6 ? 5 : 9000));
            for (const request of asked) request.catch(() => {});
            for (let i = random(30); i > 0; i--) await undefined;
        }
        statuses.add(session.lifecycle);
        await session.disconnect();
        await settle();
        const outcomes = await Promise.all(asked.map(outcome));
        const { length } = told;
        await pass(0);
        expect([outcomes.includes("waits"), server.open, session.lifecycle, told.length - length], `run ${run}`).toEqual([false, 0, "dead", 0]);
        exchangeMs = () => 10;
        Object.assign(server, { accept: () => {}, isSilent: false, answer: answersEverything });
        session.connect(server.connection()).catch(() => {});
        const last = session.send(question());
        await pass(30_000);
        expect(await outcome(last), `run ${run}`).toBe("NearestDc");
        await session.disconnect();
        await settle();
        for (const timer of pauses) clearTimeout(timer as never);
        await pass(10_000);
        expect([server.open, vi.getTimerCount()], `run ${run}`).toEqual([0, 0]);
    }
    expect([...statuses].sort()).toEqual(["connected", "connecting", "dead", "reconnecting"]);
});

test("after any faults of the server every request ends by itself", { timeout: 50_000 }, async () => {
    for (let run = 0; run < RUNS; run++) {
        const random = randomNumbers(run);
        exchangeMs = () => random(50);
        const { server, session } = await openSession({ prefersTemporaryKeys: random(3) === 0, isMainSender: random(2) === 0, purpose: "requests", isHome: () => true });
        server.accept = async () => {
            if (!random(6)) throw new Error("refused");
        };
        const notice = (msgId: bigInt.BigInteger) =>
            oneOf<{ getBytes(): Buffer }>(
                random,
                new Api.BadServerSalt({ badMsgId: msgId, badMsgSeqno: 0, errorCode: 48, newServerSalt: bigInt(random(99)) }),
                new Api.BadMsgNotification({ badMsgId: msgId, badMsgSeqno: 0, errorCode: oneOf(random, 16, 17, 18, 20, 32, 64) }),
                new Api.NewSessionCreated({ firstMsgId: msgId.add(random(2) ? 0 : 1_000_000), uniqueId: bigInt(1), serverSalt: bigInt(1) }),
                new Api.MsgsAck({ msgIds: [msgId] })
            );
        server.answer = (request, msgId) => {
            if (request instanceof Api.auth.BindTempAuthKey) return random(4) ? yes : refusal(400, "OTHER");
            if (!answersEverything(request)) return undefined;
            const kind = random(12);
            if (kind === 0) return undefined;
            if (kind === 1) return refusal(400, "CONNECTION_NOT_INITED");
            if (kind === 2) return refusal(401, "AUTH_KEY_PERM_EMPTY");
            if (kind > 6) return nearest();
            server.tell(notice(msgId));
            return undefined;
        };
        const states: RequestState[] = [];
        for (let step = 4 + random(12); step >= 0; step--) {
            const action = random(8);
            if (action < 5) {
                const isMessage = random(2) === 0;
                const state = new RequestState(isMessage ? message(`${step}`) : question());
                const earlier = states.filter(({ request }) => request instanceof Api.messages.SendMessage).at(-1);
                if (isMessage && earlier) state.follows = [earlier];
                states.push(state);
                session.addStateToQueue(state);
            } else if (action === 5) server.drop(trouble(random));
            else await pass(random(action === 6 ? 5 : 9000));
        }
        Object.assign(server, { accept: () => {}, answer: answersEverything });
        await pass(200_000);
        expect((await Promise.all(states.map(({ promise }) => outcome(promise)))).filter((result) => result === "waits"), `run ${run}`).toEqual([]);
        await session.disconnect();
    }
});
