import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { TelegramClient } from "../../teleproto";
import type { MTProtoSender } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { Api } from "../../teleproto/tl";
import { message, serverState, short } from "./objects";
import { fakeClient, running } from "./running";

afterEach(() => void vi.useRealTimers());

test("a client whose connection was given up does not keep the process alive", async () => {
    vi.useFakeTimers();
    const fake = fakeClient(() => undefined);
    fake.manager.start();
    fake.manager.state = { pts: 100, qts: 10, date: 1, seq: 5 };
    fake.client.invoke = () => Promise.reject(new Error("Cannot send requests while disconnected"));
    Object.assign(fake.client, { _sender: { userDisconnected: true } });
    const timers: NodeJS.Timeout[] = [];
    const schedule = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number) => {
        const timer = schedule(callback, ms);
        timers.push(timer);
        return timer;
    }) as never);
    await fake.manager.catchUp();
    vi.mocked(globalThis.setTimeout).mockRestore();
    assert.ok(timers.length > 0);
    assert.ok(timers.every((timer) => !timer.hasRef()));
    fake.manager.stop();
});

test("new settings are read however the server announces them", async () => {
    const fake = await running(() => undefined);
    const reload = vi.fn(async () => {});
    fake.client._reloadConfig = reload;
    fake.manager.receive(short(new Api.UpdateConfig()));
    fake.manager.receive(short(new Api.UpdateDcOptions({ dcOptions: [] })));
    assert.equal(reload.mock.calls.length, 1);
    fake.manager.receive(short(new Api.UpdateDcOptions({ dcOptions: [new Api.DcOption({ id: 2, ipAddress: "10.0.0.2", port: 443 })] })));
    fake.manager.receive(new Api.Updates({ updates: [new Api.UpdateConfig()], users: [], chats: [], date: 1, seq: 0 }));
    assert.equal(reload.mock.calls.length, 3);
});

test("the people of an answer are saved once", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const person = new Api.User({ id: bigInt(5), accessHash: bigInt(6), firstName: "Ann" });
    const from = new Api.PeerUser({ userId: person.id });
    const answers = new Map<string, unknown>([
        ["messages.SendMessage", new Api.Updates({ updates: [], users: [person], chats: [], date: 1, seq: 0 })],
        ["updates.GetDifference", new Api.updates.Difference({ newMessages: [message(1, from)], newEncryptedMessages: [], otherUpdates: [], chats: [], users: [person], state: serverState(101) })],
    ]);
    const answer = (state: { request: Api.AnyRequest; resolve(value: unknown): void }) => state.resolve(answers.get(state.request.className));
    client._sender = { addStateToQueue: answer } as unknown as MTProtoSender;
    client._connectedDeferred.resolve();
    client.updateManager.start();
    client.updateManager.state = serverState();
    const save = vi.spyOn(client.session, "processEntities");
    const cache = vi.spyOn(client.entityCache, "add");
    const countOf = async (ask: () => Promise<unknown>) => {
        save.mockClear();
        cache.mockClear();
        await ask();
        return [save.mock.calls.length, cache.mock.calls.length];
    };
    const send = new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: "", randomId: bigInt(1) });
    assert.deepEqual(await countOf(() => client.invoke(send)), [1, 1]);
    assert.deepEqual(await countOf(() => client.updateManager.catchUp()), [1, 1]);
    const incoming = new Api.Updates({ updates: [], users: [person], chats: [], date: 1, seq: 0 });
    assert.deepEqual(await countOf(async () => client.updateManager.receive(incoming)), [1, 1]);
    assert.ok(client.entityCache.has(5));
    client.updateManager.stop();
});
