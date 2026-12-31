import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../../teleproto";
import { Logger } from "../../../teleproto/extensions";
import { MemorySession } from "../../../teleproto/sessions";
import { FakeServer, clientOf, config } from "../../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const yes = { getBytes: () => Buffer.from("b5757299", "hex") };

async function pinging(onlineCloudTimeoutMs: number, isBot = false) {
    const server = new FakeServer();
    const pingedAt: number[] = [];
    server.answer = (request) => {
        if (request instanceof Api.PingDelayDisconnect) pingedAt.push(performance.now());
        if (request instanceof Api.help.GetConfig) return Object.assign(config(), { onlineCloudTimeoutMs });
        if (request instanceof Api.help.GetAppConfig) return new Api.help.AppConfigNotModified();
        if (request instanceof Api.updates.GetState) return new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 });
        return request instanceof Api.account.UpdateStatus ? yes : undefined;
    };
    const client = clientOf(server, { baseLogger: new Logger("none" as never) });
    client._bot = isBot;
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    const pingsIn = async (seconds: number) => {
        pingedAt.length = 0;
        await vi.advanceTimersByTimeAsync(seconds * 1000);
        return pingedAt.length;
    };
    return { client, server, pingsIn, pingedAt };
}

test("a user is online for five minutes after saying so, or as long as the server says", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    for (const [onlineCloudTimeoutMs, seconds] of [[undefined, 300], [120_000, 120]] as const) {
        client._config = onlineCloudTimeoutMs ? ({ onlineCloudTimeoutMs } as Api.Config) : undefined;
        client._onlineStatus.set(true);
        await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
        expect(client._isOnline()).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(client._isOnline()).toBe(false);
    }
});

test("the connection of a user who said to be online is pinged every two seconds, then once a minute again", async () => {
    for (const lastsMs of [300_000, 120_000]) {
        const { client, pingsIn } = await pinging(lastsMs);
        expect(await pingsIn(300)).toBeLessThanOrEqual(6);
        const online = client.updateStatus(true);
        const fast = await pingsIn(lastsMs / 1000);
        await online;
        expect([fast, lastsMs]).toEqual([expect.closeTo(lastsMs / 2000, -1), lastsMs]);
        expect(await pingsIn(300)).toBeLessThanOrEqual(7);
        await client.destroy();
    }
});

test("a user who goes offline is offline at once", async () => {
    const { client, pingsIn } = await pinging(300_000);
    const statuses = [client.updateStatus(true), pingsIn(20)] as const;
    expect(await statuses[1]).toBeGreaterThanOrEqual(9);
    const offline = client.invoke(new Api.InvokeWithoutUpdates({ query: new Api.account.UpdateStatus({ offline: true }) }));
    await vi.advanceTimersByTimeAsync(2500);
    await Promise.all([statuses[0], offline]);
    expect([client._isOnline(), await pingsIn(50)]).toEqual([false, 0]);
    await client.destroy();
});

test("an idle connection is checked at once when a user comes online", async () => {
    const { client, pingsIn } = await pinging(300_000);
    await pingsIn(20);
    expect(await pingsIn(0.01)).toBe(0);
    client._onlineStatus.set(true);
    expect(await pingsIn(0.01)).toBe(1);
    await client.destroy();
});

test("a refused status changes nothing", async () => {
    const { client, server } = await pinging(300_000);
    server.answer = () => new Api.RpcError({ errorCode: 400, errorMessage: "USER_INVALID" });
    const refused = client.updateStatus(true).catch(({ errorMessage }) => errorMessage);
    await vi.advanceTimersByTimeAsync(10);
    expect([await refused, client._isOnline()]).toEqual(["USER_INVALID", false]);
    await client.destroy();
});

test("a bot is online for five to six minutes after an update", async () => {
    const { client, server, pingsIn, pingedAt } = await pinging(300_000, true);
    expect(await pingsIn(60)).toBeGreaterThanOrEqual(29);
    await pingsIn(400);
    expect(await pingsIn(300)).toBeLessThanOrEqual(6);
    pingedAt.length = 0;
    const typing = new Api.UpdateUserTyping({ userId: bigInt(1), action: new Api.SendMessageTypingAction() });
    server.push(new Api.UpdateShort({ update: typing, date: 1 }).getBytes());
    const from = performance.now();
    await vi.advanceTimersByTimeAsync(600_000);
    const isFast = (at: number, index: number) => index > 0 && at - pingedAt[index - 1] < 3000;
    const lastFast = (pingedAt.filter(isFast).at(-1)! - from) / 1000;
    expect(lastFast).toBeGreaterThan(290);
    expect(lastFast).toBeLessThan(375);
    await client.destroy();
    expect(client._isOnline()).toBe(false);
});
