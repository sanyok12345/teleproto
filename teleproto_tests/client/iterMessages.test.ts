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
