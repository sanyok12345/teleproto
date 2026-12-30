import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const channel = new Api.InputPeerChannel({ channelId: bigInt(5), accessHash: bigInt(1) });
const post = (id: number) =>
    new Api.Message({ id, peerId: new Api.PeerChannel({ channelId: bigInt(5) }), date: 1000 + id, message: `post ${id}`, post: true });
const down = (newest: number, hidden: number[] = []) => Array.from({ length: newest }, (_, i) => newest - i).filter((id) => !hidden.includes(id));

function history(newest: number, hidden: number[] = [], complete = false) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const ids = down(newest);
    const invoke = vi.spyOn(client, "invoke").mockImplementation((async (request: Api.messages.GetHistory) => {
        const older = ids.findIndex((id) => id < request.offsetId);
        const start = (request.offsetId ? (older < 0 ? newest : older) : 0) + request.addOffset;
        const messages = ids.slice(Math.max(0, start), Math.max(0, start + request.limit)).filter((id) => !hidden.includes(id)).map(post);
        const page = { messages, topics: [], chats: [], users: [] };
        return complete ? new Api.messages.Messages(page) : new Api.messages.ChannelMessages({ ...page, pts: 1, count: newest });
    }) as any);
    return { client, invoke };
}

const idsOf = async (client: TelegramClient, params: object = {}) => {
    const ids: number[] = [];
    for await (const message of client.iterMessages(channel, { limit: 1000, ...params })) ids.push(message.id);
    return ids;
};

test.each([[{}], [{ reverse: true }], [{ search: "post" }]])("posts missing from a page do not end the history %j", async (params) => {
    const hidden = [440, 300, 299, 7];
    const { client } = history(450, hidden);
    const expected = down(450, hidden);
    expect(await idsOf(client, params)).toEqual("reverse" in params ? expected.reverse() : expected);
});

test("a limit is filled up from the next page", async () => {
    const { client } = history(450, [440, 320]);
    const visible = down(450, [440, 320]);
    expect(await idsOf(client, { limit: 150 })).toEqual(visible.slice(0, 150));
    expect(Array.from(await client.getMessages(channel, { limit: 20 }), (message) => message.id)).toEqual(visible.slice(0, 20));
});

test("the end of a history costs no additional request when Telegram has told its length", async () => {
    const counted = history(250);
    expect(await idsOf(counted.client)).toHaveLength(250);
    expect(counted.invoke).toHaveBeenCalledTimes(3);
    const complete = history(60, [], true);
    expect(await idsOf(complete.client)).toHaveLength(60);
    expect(complete.invoke).toHaveBeenCalledTimes(1);
});

test("an iterator can be read again from its beginning", async () => {
    const { client } = history(150, [140]);
    const messages = client.iterMessages(channel, { limit: 1000 });
    for (let round = 0; round < 2; round++) {
        let count = 0;
        for await (const _ of messages) count++;
        expect(count).toBe(149);
    }
});

test("a history that mentions an empty user can be read", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
    const users = [new Api.User({ id: bigInt(9), accessHash: bigInt(1), firstName: "Ann" }), new Api.UserEmpty({ id: bigInt(8) })];
    const message = new Api.Message({ id: 5, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "hi" });
    client.invoke = (async () => new Api.messages.Messages({ messages: [message], topics: [], chats: [], users })) as typeof client.invoke;
    for (const params of [{ limit: 1 }, { ids: 5 }]) {
        const [read] = await client.getMessages(chat, params);
        expect([read.message, (read.chat as Api.User).firstName]).toEqual(["hi", "Ann"]);
    }
});

test.each([
    [{}, "messages.GetHistory"],
    [{ search: "" }, "messages.Search"],
    [{ filter: Api.InputMessagesFilterPhotos }, "messages.Search"],
    [{ fromUser: "me" }, "messages.Search"],
    [{ topMsgId: 5 }, "messages.Search"],
    [{ replyTo: 5, search: "x" }, "messages.GetReplies"],
])("reading with %j sends one %s", async (params, className) => {
    const { client, invoke } = history(20);
    await client.getMessages(channel, { limit: 5, ...params } as object);
    expect(invoke.mock.calls.map(([request]) => (request as Api.AnyRequest).className)).toEqual([className]);
});

test("a search without a chat goes to all of them, and cannot be reversed", async () => {
    const { client, invoke } = history(20);
    await client.getMessages(undefined, { limit: 5, search: "x" });
    expect(invoke.mock.lastCall?.[0]).toMatchObject({ className: "messages.SearchGlobal", q: "x", limit: 5 });
    await expect(client.getMessages(undefined, { search: "x", reverse: true })).rejects.toThrow("Cannot reverse global search");
    expect(() => client.iterMessages(channel, { community: channel })).toThrow("Community search requires global search");
});

test("a filter may be given as a class in a search without a chat too", async () => {
    const { client, invoke } = history(20);
    await client.getMessages(undefined, { limit: 5, search: "x", filter: Api.InputMessagesFilterPhotos as never });
    expect((invoke.mock.lastCall?.[0] as unknown as Api.messages.SearchGlobal).filter).toBeInstanceOf(Api.InputMessagesFilterPhotos);
});

test("only messages between the bounds are read, and none are asked for if nothing lies between", async () => {
    const { client, invoke } = history(20);
    expect(await idsOf(client, { minId: 3, maxId: 7 })).toEqual([6, 5, 4]);
    expect(await idsOf(client, { minId: 3, maxId: 7, reverse: true })).toEqual([4, 5, 6]);
    invoke.mockClear();
    for (const reverse of [false, true]) expect(await idsOf(client, { minId: 6, maxId: 7, reverse })).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
});

test("the options of getMessages stay as they are", async () => {
    const { client } = history(20);
    for (const options of [{ minId: 3 }, { search: "x" }]) {
        const before = { ...options };
        await client.getMessages(channel, options);
        expect(Object.entries(options)).toEqual(Object.entries(before));
    }
});

test("with a limit of 0 only the messages are counted", async () => {
    const { client, invoke } = history(20);
    const counted = await client.getMessages(channel, { limit: 0 });
    expect([counted.length, counted.total, invoke.mock.calls.length]).toEqual([0, 20, 1]);
});

test("reading IDs in reverse leaves the list of the caller as it is", async () => {
    const { client } = history(20);
    const ids = Object.freeze([1, 2, 3]) as number[];
    await client.getMessages(channel, { ids, reverse: true });
    expect(ids).toEqual([1, 2, 3]);
});

test("messages asked by their IDs keep their places, missing ones and those of other chats are undefined", async () => {
    const { client, invoke } = history(20);
    const chat = new Api.InputPeerUser({ userId: bigInt(9), accessHash: bigInt(1) });
    const own = new Api.Message({ id: 2, peerId: new Api.PeerUser({ userId: bigInt(9) }), date: 1, message: "own" });
    const messages = [new Api.MessageEmpty({ id: 1 }), own, post(3)];
    invoke.mockResolvedValue(new Api.messages.Messages({ messages, topics: [], users: [], chats: [] }) as never);
    expect(Array.from(await client.getMessages(chat, { ids: [1, 2, 3] }), (message) => message?.id)).toEqual([undefined, 2, undefined]);
    invoke.mockRejectedValue(Object.assign(new Error(), { errorMessage: "MESSAGE_IDS_EMPTY" }));
    expect(Array.from(await client.getMessages(channel, { ids: [1, 2] }))).toEqual([undefined, undefined]);
    await expect(client.getMessages(chat, { ids: [1, 2] })).rejects.toMatchObject({ errorMessage: "MESSAGE_IDS_EMPTY" });
});
