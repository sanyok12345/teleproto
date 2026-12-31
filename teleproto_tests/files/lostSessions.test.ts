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
    return { client, server, part, count: () => asked };
}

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
