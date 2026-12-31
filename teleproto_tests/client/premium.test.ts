import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, type TelegramClient } from "../../teleproto";
import { downloadDcId } from "../../teleproto/network";
import { Telegram, after, countNewKeys, ownUser, question, refusal } from "../network/dc/telegram";

beforeEach(() => {
    vi.useFakeTimers();
    countNewKeys();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const see = (client: TelegramClient, premium: boolean, id = 1) => {
    const users = [Object.assign(ownUser({ premium }), { id: bigInt(id) })];
    client.updateManager.receive(new Api.Updates({ updates: [], users, chats: [], date: 1, seq: 0 }));
};

test("all sessions start anew once the account has become premium and the current settings are known, and no request is lost", async () => {
    let isAnswering = false;
    const telegram = new Telegram((request) => (request instanceof Api.help.GetNearestDc && !isAnswering ? new Promise(() => {}) : undefined));
    const client = await telegram.connected();
    const idle = client._network.getSession(downloadDcId(2, 0));
    await after(100, idle.ensureConnected());
    const asked = Promise.all([undefined, 4].map((dcId) => client.invoke(question(), dcId)));
    await vi.advanceTimersByTimeAsync(100);
    const { sessionId } = client._sender!.state;
    telegram.asked.length = 0;
    see(client, false);
    await vi.advanceTimersByTimeAsync(100);
    expect(telegram.askedSince(/GetConfig/)).toEqual([]);
    isAnswering = true;
    see(client, true);
    see(client, true);
    expect(client._sender!.state.sessionId.equals(sessionId)).toBe(true);
    expect((await after(5000, asked)).map(({ thisDc }) => thisDc)).toEqual([2, 4]);
    expect([telegram.askedSince(/GetConfig/), client._sender!.state.sessionId.equals(sessionId), idle.state]).toEqual([["help.GetConfig at dc2"], false, "idle"]);
    await client.destroy();
});

test.each([{ autoReconnect: false }, { reconnectRetries: 0 }, { requestRetries: 1 }])("a client with %j survives the change to premium", async (options) => {
    const telegram = new Telegram();
    const client = await telegram.connected(options);
    telegram.at("dc2").delayMs = 50;
    const asked = Promise.all([undefined, 4].map((dcId) => client.invoke(question(), dcId)));
    await vi.advanceTimersByTimeAsync(10);
    await after(3000, client._renewSessions());
    expect((await asked).map(({ thisDc }) => thisDc)).toEqual([2, 4]);
    expect((await after(1000, client.invoke(question()))).thisDc).toBe(2);
    await client.destroy();
});

test("sessions are renewed as soon as a busy server tells its settings, and not at all by a stopped client", async () => {
    let refusals = 0;
    const telegram = new Telegram((request) => (request instanceof Api.help.GetConfig && refusals-- > 0 ? refusal(500, "INTERNAL") : undefined));
    const client = await telegram.connected();
    const restarted = vi.spyOn(client, "_restartSessions");
    refusals = 2;
    const renewed = client._renewSessions();
    await vi.advanceTimersByTimeAsync(2900);
    expect(restarted).not.toHaveBeenCalled();
    await after(200, renewed);
    expect(restarted).toHaveBeenCalledTimes(1);
    refusals = 1;
    const stopped = client._renewSessions();
    await vi.advanceTimersByTimeAsync(100);
    await client.disconnect();
    await stopped;
    await after(5000, client.connect());
    expect(restarted).toHaveBeenCalledTimes(1);
    await client.destroy();
});

test("late news about the account that was signed in before does not count for the present one", async () => {
    const client = await new Telegram().connected();
    const renewed = vi.spyOn(client, "_renewSessions");
    see(client, false);
    see(client, true, 2);
    expect([client._premium, renewed.mock.calls.length]).toEqual([false, 0]);
    await client.destroy();
});

test("a new account is not premium until Telegram says so, a stored one is unknown", async () => {
    const telegram = new Telegram();
    const stored = await telegram.connected();
    const client = telegram.client();
    client.session.setAuthKey(undefined, 2);
    await after(100, client.connect());
    expect([stored._premium, client._premium]).toEqual([undefined, false]);
    for (const each of [stored, client]) await each.destroy();
});
