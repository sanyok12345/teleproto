import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../teleproto";
import { Logger } from "../../teleproto/extensions";
import { FakeServer, clientOf, config } from "../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const unknown = Buffer.from("78563412", "hex");

test("a user asks once for the updates missed with those that cannot be read, a second later", async () => {
    const server = new FakeServer();
    const askedAt: number[] = [];
    server.answer = (request) => {
        if (request instanceof Api.help.GetConfig) return config();
        if (request instanceof Api.updates.GetState) return new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 });
        if (!(request instanceof Api.updates.GetDifference)) return undefined;
        askedAt.push(performance.now());
        return new Api.updates.DifferenceEmpty({ date: 1, seq: 1 });
    };
    const client = clientOf(server, { baseLogger: new Logger("none" as never) });
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(3000);
    await connecting;
    askedAt.length = 0;
    const from = performance.now();
    for (let i = 0; i < 3; i++) server.push(unknown);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(askedAt.map((at) => Math.round((at - from) / 100) / 10)).toEqual([1]);
    await client.destroy();
});
