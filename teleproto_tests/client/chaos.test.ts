import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { Raw } from "../../teleproto/events";
import { transportError } from "../network/fakeServer";
import { Telegram, after, countNewKeys, filePart, ownUser, question, refusal, signedIn } from "../network/dc/telegram";
import { outcome } from "../network/openSession";

/** More runs find more: RUNS=2000 SEED=7 npx vitest run client/chaos */
const RUNS = Number(process.env.RUNS ?? 150);
const SEED = Number(process.env.SEED ?? 1);
const timeout = 20_000 + 100 * RUNS;
const PLACES = ["dc2", "dc2 media", "dc4", "dc4 media"];

const unhandled: unknown[] = [];
const note = (error: unknown) => void unhandled.push(error);

beforeEach(() => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    countNewKeys();
    unhandled.length = 0;
    process.on("unhandledRejection", note).on("uncaughtException", note);
});
afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", note).off("uncaughtException", note);
    expect(unhandled).toEqual([]);
});

function randomNumbers(run: number) {
    let seed = SEED * 10_000 + run + 1;
    return (max: number) => (seed = (seed * 48271) % 2147483647) % max;
}

type Random = ReturnType<typeof randomNumbers>;

const oneOf = <T>(random: Random, ...values: T[]) => values[random(values.length)];
const message = () => new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "hi", randomId: bigInt(1) });

function usualAnswer(request: unknown) {
    if (request instanceof Api.messages.SendMessage) return new Api.UpdateShortSentMessage({ id: 1, pts: 1, ptsCount: 0, date: 1 });
    if (request instanceof Api.auth.ImportBotAuthorization) return signedIn(ownUser({ bot: true }));
    return request instanceof Api.auth.LogOut ? new Api.auth.LoggedOut({}) : undefined;
}

const news = (random: Random) => new Api.Updates({ updates: [], users: [ownUser({ premium: random(2) === 0 })], chats: [], date: 1, seq: 0 });

/** Servers that misbehave until they are healed. */
function troubled(random: Random) {
    let isHealed = false;
    const pauses = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number) => new Promise<void>((resolve) => void pauses.add(setTimeout(resolve, ms)));
    const telegram = new Telegram((request, place) => {
        const isAsked = request instanceof Api.help.GetNearestDc || request instanceof Api.messages.SendMessage || request instanceof Api.upload.GetFile;
        if (isHealed || random(4)) return usualAnswer(request);
        if (!random(3)) return new Promise(() => {});
        if (!isAsked) return refusal(500, "INTERNAL");
        const isAtHome = place === "dc2" && request instanceof Api.help.GetNearestDc;
        return refusal(...oneOf<[number, string]>(random, [500, "INTERNAL"], [420, "FLOOD_WAIT_3"], [400, "MSG_ID_INVALID"], [401, "AUTH_KEY_UNREGISTERED"], isAtHome ? [303, "USER_MIGRATE_4"] : [-503, "Timeout"]));
    });
    telegram.accept = async () => {
        if (isHealed) return;
        if (!random(4)) await later(random(4000));
        if (!random(6)) throw new Error("refused");
    };
    const heal = () => {
        isHealed = true;
        for (const place of PLACES) telegram.at(place).isSilent = false;
    };
    return { telegram, heal, stop: () => pauses.forEach(clearTimeout) };
}

function begin(run: number, optionsOf: (random: Random) => TelegramClientParams) {
    const random = randomNumbers(run);
    const { telegram, heal, stop } = troubled(random);
    const client = telegram.client(optionsOf(random));
    client.addEventHandler(() => {}, new Raw({}));
    const asked: Promise<unknown>[] = [];
    const ask = (request: Promise<unknown>) => void (request.catch(() => {}), asked.push(request));
    const somewhere = () => telegram.at(oneOf(random, ...PLACES));
    const actions = [
        () => ask(client.invoke(question())),
        () => ask(client.invoke(question(), 4)),
        () => ask(client.invoke(message())),
        () => ask(client._files.run(oneOf(random, "download", "upload"), oneOf(random, 2, 4), filePart)),
        () => somewhere().drop(oneOf(random, new Error("cut"), transportError(-404), transportError(-429))),
        () => void (somewhere().isSilent = random(2) === 0),
        () => ask(client._switchDC(oneOf(random, 2, 4))),
        () => client._restartSessions(),
        () => client._onlineStatus.set(random(2) === 0),
        () => client.updateManager.receive(news(random)),
        () => ask(client.disconnect()),
        () => ask(client.connect()),
        () => ask(client.start({ botAuthToken: "1:a" })),
        () => void (client.connected && !random(4) && ask(client.logOut())),
    ];
    const act = () => actions[random(actions.length)]();
    const open = () => PLACES.reduce((sum, place) => sum + telegram.at(place).open, 0);
    const waiting = async () => (await Promise.all(asked.map(outcome))).filter((result) => result === "waits").length;
    ask(client.connect());
    return { client, random, act, ask, heal, stop, open, waiting };
}

const passSome = (random: Random) => vi.advanceTimersByTimeAsync(random(random(2) ? 20 : 9000));

test("a client that is destroyed after any trouble leaves nothing behind", { timeout }, async () => {
    for (let run = 0; run < RUNS; run++) {
        const { client, random, act, stop, open, waiting } = begin(run, (random) => ({
            pfs: random(3) === 0,
            autoReconnect: random(5) > 0,
            reconnectRetries: random(3) ? Infinity : random(4),
            requestRetries: random(2) ? undefined : 1 + random(4),
        }));
        for (let step = 2 + random(14); step >= 0; step--) {
            act();
            if (random(2)) await passSome(random);
            for (let i = random(30); i > 0; i--) await undefined;
        }
        await after(0, client.destroy());
        await vi.advanceTimersByTimeAsync(1000);
        stop();
        const left = { waiting: await waiting(), open: open(), timers: vi.getTimerCount(), unhandled: unhandled.map(String) };
        expect(left, `run ${run}`).toEqual({ waiting: 0, open: 0, timers: 0, unhandled: [] });
    }
});

test("once the servers behave again every request of a running client ends, and new ones are answered", { timeout }, async () => {
    for (let run = 0; run < RUNS; run++) {
        const { client, random, act, ask, heal, stop, waiting } = begin(run, (random) => ({ pfs: random(3) === 0 }));
        for (let step = 2 + random(14); step >= 0; step--) {
            act();
            if (random(2)) await passSome(random);
        }
        heal();
        await vi.advanceTimersByTimeAsync(400_000);
        ask(client.connect());
        await vi.advanceTimersByTimeAsync(10_000);
        const answers = await after(60_000, Promise.allSettled([undefined, 4].map((dcId) => client.invoke(question(), dcId))));
        expect([await waiting(), ...answers.map(({ status }) => status)], `run ${run}`).toEqual([0, "fulfilled", "fulfilled"]);
        await after(1000, client.destroy());
        stop();
        expect(vi.getTimerCount(), `run ${run}`).toBe(0);
    }
});
