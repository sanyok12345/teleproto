import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { Album, type AlbumEvent } from "../../teleproto/events/Album";
import { MemorySession } from "../../teleproto/sessions";

const part = (id: number, groupedId = 5, userId = 9) =>
    new Api.UpdateNewMessage({
        message: new Api.Message({ id, peerId: new Api.PeerUser({ userId: bigInt(userId) }), date: 1, message: "", groupedId: bigInt(groupedId) }),
        pts: id,
        ptsCount: 1,
    });

function connected() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
    client._entityCache.add([9, 10].map((id) => new Api.User({ id: bigInt(id), accessHash: bigInt(1) })));
    const error = vi.spyOn(client._log, "error").mockImplementation(() => {});
    const receive = async (...parts: Api.UpdateNewMessage[]) => {
        for (const update of parts) await client.updates.dispatch(update);
        await vi.advanceTimersByTimeAsync(500);
    };
    return { client, error, receive };
}

const collector = () => {
    const albums: number[][] = [];
    return { albums, handler: ({ messages }: AlbumEvent) => void albums.push(messages.map(({ id }) => id)) };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("every handler gets an album once, however it was added", async () => {
    const { client, receive } = connected();
    const [first, second, third, fourth] = [collector(), collector(), collector(), collector()];
    const shared = new Album({});
    client.addEventHandler(first.handler, shared);
    client.addEventHandler(second.handler, shared);
    client.addEventHandler(third.handler, new Album({}));
    client.updates.on(new Album({}), fourth.handler);
    await receive(part(1), part(2), part(3, 6), part(4));
    for (const { albums } of [first, second, third, fourth]) expect(albums).toEqual([[3], [1, 2, 4]]);
    expect(client._ALBUMS.size).toBe(0);
});

test("an album waits half a second after its last part", async () => {
    const { client } = connected();
    const { albums, handler } = collector();
    client.addEventHandler(handler, new Album({}));
    await client.updates.dispatch(part(1));
    await vi.advanceTimersByTimeAsync(400);
    await client.updates.dispatch(part(2));
    await vi.advanceTimersByTimeAsync(499);
    expect(albums).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(albums).toEqual([[1, 2]]);
});

test("a failed album handler is reported like any other", async () => {
    const { client, error, receive } = connected();
    const failure = new Error("no space");
    const fail = async () => {
        throw failure;
    };
    const onError = vi.fn(async () => {});
    client.onError = onError;
    client.addEventHandler(fail, new Album({}));
    await receive(part(1));
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(error).toHaveBeenCalledWith("Error in event handler: Error: no space");
    const caught = vi.fn();
    client.updates.catch(caught).on(new Album({}), fail);
    await receive(part(2));
    expect(caught.mock.calls).toEqual([[failure, expect.objectContaining({ pts: 2 })]]);
});

test("albums of client.updates.on pass its filters", async () => {
    const { client, receive } = connected();
    const [chosen, long] = [collector(), collector()];
    client.updates.on(new Album({ chats: [10] }), chosen.handler);
    client.updates.on(new Album({}), long.handler, { chats: [9], func: ({ message }: any) => message.id > 1 });
    await receive(part(1), part(2, 6), part(3, 7, 10));
    expect([chosen.albums, long.albums]).toEqual([[[3]], [[2]]]);
});

test("a stopped client delivers no album", async () => {
    const { client } = connected();
    const { albums, handler } = collector();
    client.addEventHandler(handler, new Album({}));
    await client.updates.dispatch(part(1));
    await client.disconnect();
    await vi.advanceTimersByTimeAsync(500);
    expect([albums, client._ALBUMS.size]).toEqual([[], 0]);
});
