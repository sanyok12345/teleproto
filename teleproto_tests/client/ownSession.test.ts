import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Api } from "../../teleproto";
import { Logger, LogLevel } from "../../teleproto/extensions/Logger";
import { BaseSession } from "../../teleproto/sessions";
import { FakeServer, clientOf, config, knownKey } from "../network/fakeServer";

const unhandled = vi.fn();
beforeEach(() => {
    vi.useFakeTimers();
    process.on("unhandledRejection", unhandled);
});
afterEach(() => {
    vi.useRealTimers();
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
});

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function connected(session: BaseSession) {
    const server = new FakeServer();
    server.answer = (request) => {
        if (request instanceof Api.help.GetConfig) return config([2, 4].map((id) => ({ id, ip: `10.0.0.${id}` })));
        return request instanceof Api.updates.GetState ? new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 }) : undefined;
    };
    const logs: string[] = [];
    const baseLogger = new Logger(LogLevel.WARN);
    baseLogger.handler = ({ level, message }) => void logs.push(`${level}: ${message}`);
    const client = clientOf(server, { baseLogger }, session);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    return { client, logs };
}

async function timeOf(task: Promise<unknown>, atMostMs: number): Promise<number> {
    const startedAt = Date.now();
    const done = task.then(() => Date.now() - startedAt);
    await vi.advanceTimersByTimeAsync(atMostMs);
    return done;
}

test("a session that saves in the background is waited for, also for the last state of the updates", async () => {
    const saved: unknown[] = [];
    class SlowSession extends BaseSession {
        async ensureSaved() {
            await later(3000);
            saved.push(this.getUpdateState());
        }
    }
    const { client, logs } = await connected(new SlowSession());
    expect(await timeOf(client.disconnect(), 5000)).toBe(3000);
    expect([saved, logs]).toEqual([[expect.objectContaining({ pts: 1 })], []]);
    await timeOf(client.destroy(), 5000);
});

test.each([
    ["never answers", () => new Promise<void>(() => {}), 10_000, "the storage does not answer"],
    ["fails", async () => Promise.reject(new Error("the disk is full")), 0, "the disk is full"],
])("a session that %s does not hold the client", async (_, ensureSaved, ms, reason) => {
    const { client, logs } = await connected(Object.assign(new BaseSession(), { ensureSaved }));
    expect(await timeOf(client.disconnect(), 11_000)).toBe(ms);
    expect(logs).toEqual([`error: The last changes of the session are not saved: Error: ${reason}`]);
    await timeOf(client.destroy(), 11_000);
});

test("a session of an older program that cannot be waited for is not a failure", async () => {
    const { client, logs } = await connected(Object.assign(new BaseSession(), { ensureSaved: undefined }) as never);
    expect(await timeOf(client.disconnect(), 100)).toBe(0);
    expect(logs).toEqual([]);
    await timeOf(client.destroy(), 100);
});

test("an account moves to another data center even if the session cannot be saved at that moment", async () => {
    let failures = 0;
    class DatabaseSession extends BaseSession {
        async save() {
            if (failures-- > 0) throw new Error("the database is down");
        }
    }
    const session = new DatabaseSession();
    session.setAuthKey(knownKey(), 4);
    const { client, logs } = await connected(session);
    failures = 1;
    await timeOf(client._switchDC(4), 2000);
    expect([session.dcId, client.connected, logs]).toEqual([4, true, ["warn: Failed to save the move to dc 4: Error: the database is down"]]);
    await client.destroy();
});

test("a session is saved before it is asked for the state of the updates", async () => {
    const calls: string[] = [];
    class WatchedSession extends BaseSession {
        save() {
            calls.push("save");
        }

        getUpdateState() {
            calls.push("updates");
            return super.getUpdateState();
        }
    }
    const { client } = await connected(new WatchedSession());
    expect(calls.slice(0, 2)).toEqual(["save", "updates"]);
    await client.destroy();
});
