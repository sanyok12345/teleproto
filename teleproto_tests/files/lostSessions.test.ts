import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../teleproto";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { Logger } from "../../teleproto/extensions";
import { FakeServer, clientOf, config, knownKey } from "../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const nearest = () => new Api.NearestDc({ country: "NL", thisDc: 2, nearestDc: 2 });
const isPart = (request: unknown) => request instanceof Api.help.GetNearestDc;

async function downloading(answer: (count: number) => ReturnType<FakeServer["answer"]>, options: TelegramClientParams = {}) {
    const server = new FakeServer();
    let asked = 0;
    server.answer = (request) => {
        if (request instanceof Api.help.GetConfig) return config([{ id: 2, ip: "10.0.0.2" }]);
        return isPart(request) ? answer(++asked) : undefined;
    };
    const client = clientOf(server, { baseLogger: new Logger("none" as never), ...options });
    client.session.setDC(2, "10.0.0.2", 443);
    client.session.setAuthKey(knownKey(), 2);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    const part = () => client._files.run("download", 2, () => new Api.help.GetNearestDc()).then(({ thisDc }) => thisDc, (error: Error) => error.message);
    const loseSession = () => {
        const { session } = server.requests.findLast(({ request }) => isPart(request))!;
        server["links"].findLast(({ sessionId }) => sessionId.toString("hex") === session)!.end(new Error("dropped"));
    };
    return { client, server, part, loseSession, count: () => asked };
}

test("parts whose session has ended without an answer are asked for again in the next one", async () => {
    const { client, server, part, count } = await downloading((asked) => (asked <= 4 ? undefined : nearest()), { autoReconnect: false });
    const parts = [part(), part(), part(), part()];
    await vi.advanceTimersByTimeAsync(100);
    expect(count()).toBe(4);
    for (const link of server["links"].slice(1)) link.end(new Error("dropped"));
    await vi.advanceTimersByTimeAsync(1000);
    expect([await Promise.all(parts), count()]).toEqual([[2, 2, 2, 2], 8]);
    await client.destroy();
});

test("a part is given up when its sixth session ends", async () => {
    const { client, part, loseSession, count } = await downloading(() => undefined, { autoReconnect: false });
    const refused = part();
    for (let ended = 0; ended < 6; ended++) {
        for (let second = 0; second < 60 && count() === ended; second++) await vi.advanceTimersByTimeAsync(1000);
        loseSession();
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect([await refused, count()]).toEqual(["Connection to dc 2 was lost", 6]);
    await client.destroy();
});

test("a part waits through an outage in the next session when its own gives up", async () => {
    const { client, server, part, loseSession, count } = await downloading((asked) => (asked === 1 ? undefined : nearest()), { reconnectRetries: 0 });
    const running = part();
    await vi.advanceTimersByTimeAsync(100);
    server.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    loseSession();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(count()).toBe(1);
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await running).toBe(2);
    await client.destroy();
});

test("a session that never comes up ends the transfer with the error of the connection", async () => {
    const { client, server, part } = await downloading(() => nearest(), { connectionRetries: 1 });
    server.accept = () => {
        throw new Error("ECONNREFUSED");
    };
    const dialed = server.dialed.length;
    const refused = part();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await refused).toBe("ECONNREFUSED");
    expect(server.dialed.length - dialed).toBeLessThanOrEqual(4);
    await client.destroy();
});

test("a download goes on when its client is stopped, in a session that ends by itself", async () => {
    const { client, server, part } = await downloading((asked) => (asked === 1 ? undefined : nearest()));
    const running = part();
    await vi.advanceTimersByTimeAsync(100);
    const dialed = server.dialed.length;
    await client.disconnect();
    await vi.advanceTimersByTimeAsync(1000);
    expect([await running, server.dialed.length]).toEqual([2, dialed + 1]);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(vi.getTimerCount()).toBe(0);
    await client.destroy();
});

test("a destroyed client loads nothing more", async () => {
    const { client, server, part } = await downloading(() => undefined);
    const running = part();
    await vi.advanceTimersByTimeAsync(100);
    const dialed = server.dialed.length;
    await client.destroy();
    await vi.advanceTimersByTimeAsync(1000);
    expect([await running, server.dialed.length, vi.getTimerCount()]).toEqual(["Network is closed", dialed, 0]);
});

test("an address that serves no files any more is left with the settings that name the next one", async () => {
    const { client, server, part } = await downloading((asked) => (asked <= 2 ? new Api.RpcError({ errorCode: 400, errorMessage: "MTPROTO_CLUSTER_INVALID" }) : nearest()));
    const { answer } = server;
    server.answer = (request, msgId) => (request instanceof Api.help.GetConfig ? config([{ id: 2, ip: "10.0.0.3" }]) : answer(request, msgId));
    server.requests.length = server.dialed.length = 0;
    const parts = Promise.all([part(), part()]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await parts).toEqual([2, 2]);
    expect(server.names().filter((name) => name === "help.GetConfig")).toHaveLength(1);
    expect(server.dialed.at(-1)).toBe("10.0.0.3:443");
    await client.destroy();
});

test("a data center that refuses at every address ends the transfer", async () => {
    const { client, part, count } = await downloading(() => new Api.RpcError({ errorCode: 400, errorMessage: "MTPROTO_CLUSTER_INVALID" }));
    const refused = part();
    await vi.advanceTimersByTimeAsync(30_000);
    expect([await refused, count()]).toEqual([expect.stringContaining("MTPROTO_CLUSTER_INVALID"), 6]);
    await client.destroy();
});
