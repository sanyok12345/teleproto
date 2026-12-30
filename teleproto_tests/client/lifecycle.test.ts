import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MTProtoSender } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { NewMessage, Raw } from "../../teleproto/events";

const config = { date: 1000, expires: 4600, dcOptions: [] } as unknown as Api.Config;

function connected() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const sender = {
        userDisconnected: false,
        isConnected: () => !sender.userDisconnected,
        disconnect: async () => void (sender.userDisconnected = true),
    };
    client._sender = sender as unknown as MTProtoSender;
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    return { client, warn };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function online(answers: (() => unknown)[] = []) {
    let status = "disconnected";
    vi.spyOn(MTProtoSender.prototype, "isConnected").mockImplementation(() => status === "connected");
    vi.spyOn(MTProtoSender.prototype, "connect").mockImplementation(async () => Boolean((status = "connected")));
    vi.spyOn(MTProtoSender.prototype, "disconnect").mockImplementation(async () => void (status = "dead"));
    vi.spyOn(MTProtoSender.prototype, "send").mockImplementation(async () => (answers.shift() ?? (() => config))() as never);
}

class SlowSession extends MemorySession {
    loaded: (() => void)[] = [];

    load() {
        return new Promise<void>((resolve) => this.loaded.push(resolve));
    }
}

test("the own account is asked for once however many updates wait for it", async () => {
    const { client } = connected();
    let answer!: (users: Api.User[]) => void;
    const invoke = vi.spyOn(client, "invoke").mockImplementation(() => new Promise((resolve) => (answer = resolve as never)) as never);
    const seen: number[] = [];
    client.addEventHandler(({ message }: any) => void seen.push(message.id), new NewMessage({}));
    const peerId = new Api.PeerUser({ userId: bigInt(9) });
    for (let id = 1; id <= 50; id++) {
        const message = new Api.Message({ id, peerId, date: 1, message: "" });
        void client.updates.dispatch(new Api.UpdateNewMessage({ message, pts: id, ptsCount: 1 }));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
    answer([new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toHaveLength(50);
});

test("handlers of every kind get the first updates in order", async () => {
    for (const builder of [undefined, new Raw({}), new NewMessage({})]) {
        const { client } = connected();
        vi.spyOn(client, "invoke").mockResolvedValue([new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true })] as never);
        const seen: number[] = [];
        client.addEventHandler(({ message }: any) => void seen.push(message.id), builder);
        for (let id = 1; id <= 5; id++) {
            const message = new Api.Message({ id, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "" });
            void client.updates.dispatch(new Api.UpdateNewMessage({ message, pts: id, ptsCount: 1 }));
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(seen).toEqual([1, 2, 3, 4, 5]);
    }
});

test("a lost question about the own account holds updates back for five seconds only", async () => {
    const { client } = connected();
    vi.spyOn(client, "invoke").mockReturnValue(new Promise(() => {}) as never);
    const seen = vi.fn();
    client.addEventHandler(seen, new Raw({}));
    void client.updates.dispatch(new Api.UpdateConfig());
    await vi.advanceTimersByTimeAsync(4999);
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toHaveBeenCalledTimes(1);
});
