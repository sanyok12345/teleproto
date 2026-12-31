import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../../teleproto";
import { Album, NewMessage, type AlbumEvent, type NewMessageEvent } from "../../../teleproto/events";
import type { MTProtoSender } from "../../../teleproto/network";
import { MemorySession } from "../../../teleproto/sessions";

afterEach(() => void vi.useRealTimers());

const channel = (id: number) => new Api.Channel({ id: bigInt(id), accessHash: bigInt(1), title: `c${id}`, photo: new Api.ChatPhotoEmpty(), date: 1 });
const post = (channelId: number, id = 1, groupedId?: number) => {
    const message = new Api.Message({ id, peerId: new Api.PeerChannel({ channelId: bigInt(channelId) }), date: 1, message: "", groupedId: groupedId === undefined ? undefined : bigInt(groupedId) });
    return Object.assign(new Api.UpdateNewChannelMessage({ message, pts: id, ptsCount: 1 }), { _entities: new Map() });
};

function listening(names: Record<string, () => unknown> = {}) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._sender = { isConnected: () => true, userDisconnected: false } as unknown as MTProtoSender;
    client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
    const error = vi.spyOn(client._log, "error").mockImplementation(() => {});
    const resolved: string[] = [];
    vi.spyOn(client, "invoke").mockImplementation(async (request) => {
        const { username } = request as Api.contacts.ResolveUsername;
        resolved.push(username);
        const answer = names[username]?.();
        if (!answer) throw Object.assign(new Error("nobody"), { errorMessage: "USERNAME_NOT_OCCUPIED" });
        return answer as never;
    });
    return { client, resolved, error };
}

const found = (id: number) => () =>
    new Api.contacts.ResolvedPeer({ peer: new Api.PeerChannel({ channelId: bigInt(id) }), chats: [channel(id)], users: [] });

test("a chat that cannot be found does not silence the others", async () => {
    const { client } = listening({ good: found(7) });
    const [listed, builder, last, excluded] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const failures: Error[] = [];
    client.updates.catch((error) => void failures.push(error));
    client.updates.on("newChannelMessage", (_update, next) => (listed(), next()), { chats: ["gone", "good"] });
    client.updates.on("newChannelMessage", (_update, next) => (excluded(), next()), { chats: ["gone"], blacklistChats: true });
    client.updates.on(new NewMessage({ chats: ["gone"] }), (_event, next) => (builder(), next()));
    client.updates.on("newChannelMessage", (_update, next) => (last(), next()));
    await client.updates.dispatch(post(7));
    await client.updates.dispatch(post(8));
    expect([listed, excluded, builder, last].map(({ mock }) => mock.calls.length)).toEqual([1, 0, 0, 2]);
    expect(new Set(failures.map(({ message }) => message))).toEqual(new Set(['No user has "gone" as username']));
});

test("a name is looked up once for all updates and again after half a minute", async () => {
    vi.useFakeTimers({ now: 0 });
    const names: Record<string, () => unknown> = {};
    const { client, resolved } = listening(names);
    const seen = vi.fn();
    client.addEventHandler(seen, new NewMessage({ chats: ["later"] }));
    const receive = () => Promise.all([1, 2, 3].map(() => client.updates.dispatch(post(7))));
    await receive();
    const at: number[] = [];
    for (let second = 1; second <= 100; second++) {
        const before = resolved.length;
        await vi.advanceTimersByTimeAsync(1000);
        await receive();
        if (resolved.length > before) at.push(second);
    }
    expect([at, resolved.length]).toEqual([[30, 60, 90], 4]);
    names.later = found(7);
    await vi.advanceTimersByTimeAsync(20_000);
    await receive();
    expect(seen).toHaveBeenCalledTimes(3);
});

test("a name that could not be looked up offline is looked up at the next update", async () => {
    vi.useFakeTimers({ now: 0 });
    const names: Record<string, () => unknown> = {};
    const { client, resolved } = listening(names);
    const seen = vi.fn();
    client.addEventHandler(seen, new NewMessage({ chats: ["later"] }));
    const connected = vi.spyOn(client, "connected", "get").mockReturnValue(false);
    await client.updates.dispatch(post(7));
    connected.mockReturnValue(true);
    names.later = found(7);
    await client.updates.dispatch(post(7));
    expect([seen.mock.calls.length, resolved.length]).toEqual([1, 2]);
});

test("a lookup that says nothing about the name is repeated with the next update", async () => {
    vi.useFakeTimers({ now: 0 });
    const troubles = [{ code: 401 }, { code: 500 }];
    const { client, resolved } = listening({
        news: () => {
            const trouble = troubles.shift();
            if (trouble) throw Object.assign(new Error("not now"), trouble);
            return found(7)();
        },
    });
    const seen = vi.fn();
    client.addEventHandler(seen, new NewMessage({ chats: ["news"] }));
    for (let update = 1; update <= 4; update++) await client.updates.dispatch(post(7));
    expect([seen.mock.calls.length, resolved.length]).toEqual([2, 3]);
});

test("a lookup without an answer holds updates back only until the next one is answered", async () => {
    vi.useFakeTimers({ now: 0 });
    let asked = 0;
    const { client } = listening({ news: () => (++asked === 1 ? new Promise(() => {}) : found(7)()) });
    const seen: number[] = [];
    client.addEventHandler(({ message }: NewMessageEvent) => void seen.push(message.id), new NewMessage({ chats: ["news"] }));
    void client.updates.dispatch(post(7, 1));
    await vi.advanceTimersByTimeAsync(10_000);
    await client.updates.dispatch(post(7, 2));
    expect([seen, asked]).toEqual([[1, 2], 2]);
});

test.each(Array.from({ length: 30 }, (_, ticks) => ticks))("posts that come %i ticks apart while chats are looked up keep their order", async (ticks) => {
    const { client } = listening({ news: found(8) });
    client.session.processEntities([Object.assign(channel(7), { username: "saved" })]);
    const chats = ["saved", "news"];
    const seen: number[][] = [[], [], [], []];
    const into = (list: number[]) => ({ message }: { message: { id: number } }) => void list.push(message.id);
    client.addEventHandler(into(seen[0]), new NewMessage({ chats }));
    client.updates.on("newChannelMessage", into(seen[1]) as never, { chats, independent: true });
    client.updates.on(new NewMessage({ chats }), into(seen[2]), { independent: true });
    client.updates.on(new NewMessage({}), into(seen[3]), { chats, independent: true });
    const done: Promise<void>[] = [];
    for (const id of [1, 2, 3, 4]) {
        done.push(client.updates.dispatch(post(7, id)));
        for (let i = 0; i < ticks; i++) await Promise.resolve();
    }
    await Promise.all(done);
    expect(seen).toEqual(seen.map(() => [1, 2, 3, 4]));
});

test("a chat that becomes known while its name cannot be asked for is heard at once", async () => {
    vi.useFakeTimers({ now: 0 });
    const refused = () => {
        throw Object.assign(new Error("wait"), { code: 420, seconds: 3600 });
    };
    for (const answer of [refused, () => new Promise(() => {})]) {
        const { client, resolved } = listening({ news: answer });
        const seen = vi.fn();
        client.addEventHandler(seen, new NewMessage({ chats: ["news"] }));
        void client.updates.dispatch(post(8));
        await vi.advanceTimersByTimeAsync(1000);
        client.session.processEntities([Object.assign(channel(7), { username: "news" })]);
        await client.updates.dispatch(post(7));
        expect([seen.mock.calls.length, resolved.length]).toEqual([1, 1]);
    }
});

test("a filter for the own chat does not take a contact called me", async () => {
    const { client } = listening();
    client.session.processEntities([new Api.User({ id: bigInt(9), accessHash: bigInt(1), firstName: "me" })]);
    const seen = vi.fn();
    client.addEventHandler(seen, new NewMessage({ chats: ["me"] }));
    const own = (id: number) => new Api.UpdateNewMessage({ message: new Api.Message({ id, peerId: new Api.PeerUser({ userId: bigInt(1) }), date: 1, message: "" }), pts: id, ptsCount: 1 });
    await Promise.all([1, 2, 3].map((id) => client.updates.dispatch(own(id))));
    expect(seen).toHaveBeenCalledTimes(3);
});

test("a filter takes entities and numbers of any kind", async () => {
    const { client, resolved } = listening();
    const foreign = { toString: () => "-1000000000007" };
    for (const chat of [channel(7), new Api.PeerChannel({ channelId: bigInt(7) }), "-1000000000007", bigInt(-1000000000007), foreign]) {
        const seen = vi.fn();
        const builder = new NewMessage({ chats: [chat as never] });
        client.addEventHandler(seen, builder);
        await client.updates.dispatch(post(7));
        await client.updates.dispatch(post(8));
        expect(seen).toHaveBeenCalledTimes(1);
        client.removeEventHandler(seen, builder);
    }
    expect(resolved).toEqual([]);
});

test("one album builder serves two clients", async () => {
    vi.useFakeTimers();
    const builder = new Album({});
    const received: [unknown, number[]][] = [];
    const clients = [listening().client, listening().client];
    for (const client of clients) client.addEventHandler((event: AlbumEvent) => void received.push([event.client, event.messages.map(({ id }) => id)]), builder);
    for (const id of [1, 2]) for (const client of clients) await client.updates.dispatch(post(7, id, 5));
    await vi.advanceTimersByTimeAsync(500);
    expect(received.map(([client, ids]) => [clients.indexOf(client as TelegramClient<MemorySession>), ids])).toEqual([[0, [1, 2]], [1, [1, 2]]]);
});

test("the predicate of a filter may be a method of its options", async () => {
    const { client } = listening();
    class Wanted {
        private readonly ids = new Set([2]);
        func({ message }: any) {
            return this.ids.has(message.id);
        }
    }
    const seen: number[] = [];
    client.updates.on("newChannelMessage", ({ message }) => void seen.push(message.id), new Wanted());
    for (const id of [1, 2, 3]) await client.updates.dispatch(post(7, id));
    expect(seen).toEqual([2]);
});

test("only a handler with chats needs to know the chat of an update", async () => {
    const { client } = listening();
    const [every, ofOneChat] = [vi.fn(), vi.fn()];
    const failures: string[] = [];
    client.updates.catch((error) => void failures.push(error.message));
    client.updates.on("own" as never, (_update, next) => (every(), next()));
    client.updates.on("own" as never, ofOneChat, { chats: [5] });
    await client.updates.dispatch({ className: "UpdateOwn", message: { peerId: { shop: 5 } } } as never);
    expect([every.mock.calls.length, ofOneChat.mock.calls.length, failures]).toEqual([1, 0, ["Cannot cast [object Object] to any kind of int"]]);
});
