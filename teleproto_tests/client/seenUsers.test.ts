import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { EntityCache } from "../../teleproto/entityCache";
import { NewMessage, type NewMessageEvent } from "../../teleproto/events";
import type { MTProtoSender } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";

const AUTHOR = bigInt(77);
const GROUP = bigInt(9);
const HASH = bigInt(847);
const group = new Api.Channel({ id: GROUP, accessHash: bigInt(63), title: "g", photo: new Api.ChatPhotoEmpty(), date: 1, megagroup: true });
const inputGroup = new Api.InputPeerChannel({ channelId: GROUP, accessHash: bigInt(63) });
const inputAuthor = new Api.InputPeerUser({ userId: AUTHOR, accessHash: HASH });
const author = (fields: { min?: boolean } = {}) => new Api.User({ id: AUTHOR, accessHash: HASH, firstName: "Author", ...fields });

function listening({ bot = false, stored = false } = {}) {
    const session = new MemorySession();
    if (stored) session.processEntities([author()]);
    const client = new TelegramClient(session, 1, "hash", {});
    client._sender = { isConnected: () => true, userDisconnected: false } as unknown as MTProtoSender;
    client._selfInputPeer = new Api.InputPeerUser({ userId: bigInt(1), accessHash: bigInt(1) });
    client._bot = bot;
    client._entityCache.add([group]);
    const requests: Api.users.GetUsers[] = [];
    vi.spyOn(client, "invoke").mockImplementation(async (request) => {
        requests.push(request as unknown as Api.users.GetUsers);
        return [author()] as never;
    });
    return { client, requests };
}

async function meetAuthor(client: TelegramClient, id = 5) {
    const peers: Api.TypeInputPeer[] = [];
    client.addEventHandler(async (event: NewMessageEvent) => peers.push(await client.getInputEntity(event.message.senderId!)), new NewMessage({}));
    const message = new Api.Message({ id, peerId: new Api.PeerChannel({ channelId: GROUP }), fromId: new Api.PeerUser({ userId: AUTHOR }), date: 1, message: "hi" });
    const entities = new Map<string, unknown>([["-1000000000009", group], ["77", author({ min: true })]]);
    await client._updateDispatcher.dispatch(Object.assign(new Api.UpdateNewChannelMessage({ message, pts: 1, ptsCount: 1 }), { _entities: entities }));
    return peers[0];
}

test("an author without an access hash is addressed by the message he was seen in", async () => {
    const { client, requests } = listening();
    const seen = new Api.InputPeerUserFromMessage({ peer: inputGroup, msgId: 5, userId: AUTHOR });
    expect(await meetAuthor(client)).toEqual(seen);
    expect(requests).toHaveLength(0);
    expect(((await client.getEntity(AUTHOR)) as Api.User).min).toBeUndefined();
    expect(requests.map(({ id }) => id)).toEqual([[seen]]);
});

test("a person who wrote a private message is found by that message", async () => {
    const { client, requests } = listening();
    let users: Api.TypeUser[] = [author()];
    vi.mocked(client.invoke).mockImplementation(async (request) => {
        requests.push(request as unknown as Api.users.GetUsers);
        const isLookUp = request instanceof Api.messages.GetMessages;
        const answer = isLookUp ? new Api.messages.Messages({ messages: [], topics: [], chats: [], users }) : [new Api.UserEmpty({ id: AUTHOR })];
        client._entityCache.add(answer);
        return answer as never;
    });
    const found: unknown[] = [];
    client.addEventHandler(async (event: NewMessageEvent) => found.push(await client.getInputEntity(event.chatId!).catch(() => "nobody")), new NewMessage({}));
    const write = (id: number) => client._updateDispatcher.dispatch(new Api.UpdateShortMessage({ id, userId: AUTHOR, message: "hi", pts: id, ptsCount: 1, date: 1 }));
    await write(5);
    expect(found).toEqual([inputAuthor]);
    expect(requests.map(({ className, id }) => [className, id])).toEqual([["messages.GetMessages", [new Api.InputMessageID({ id: 5 })]]]);
    client._entityCache.clear();
    users = [];
    await write(6);
    expect([found[1], requests.slice(1).map(({ className }) => className)]).toEqual(["nobody", ["messages.GetMessages", "users.GetUsers"]]);
});

test("a stored access hash goes before the message an author was seen in", async () => {
    const { client } = listening({ stored: true });
    expect(await meetAuthor(client)).toEqual(inputAuthor);
});

test("a bot reads the user by its ID", async () => {
    const { client, requests } = listening({ bot: true });
    expect(await meetAuthor(client)).toEqual(inputAuthor);
    expect(requests.map(({ id }) => id)).toEqual([[new Api.InputUser({ userId: AUTHOR, accessHash: bigInt.zero })]]);
});

test("a bot that does not know yet that it is one reads the user by its ID too", async () => {
    const { client, requests } = listening();
    client._bot = undefined;
    vi.mocked(client.invoke).mockImplementation(async (request) => {
        const { id } = request as unknown as Api.users.GetUsers;
        requests.push(request as unknown as Api.users.GetUsers);
        const isSelf = id[0] instanceof Api.InputUserSelf;
        return [isSelf ? new Api.User({ id: bigInt(1), accessHash: bigInt(1), bot: true, self: true }) : author()] as never;
    });
    expect(await meetAuthor(client)).toEqual(inputAuthor);
    expect(requests.map(({ id }) => id[0].className)).toEqual(["InputUserSelf", "InputUser"]);
});

test("the cache remembers a limited number of seen users", () => {
    const [one, two, three] = [1, 2, 3].map((id) => bigInt(id));
    const cache = new EntityCache({ max: 2 });
    for (const id of [one, two, three]) cache.addSeen(id, id.toJSNumber());
    expect([one, two, three].map((id) => cache.getSeen(id)?.messageId)).toEqual([undefined, 2, 3]);
    cache.addSeen(two, 9, inputGroup);
    expect(cache.getSeen(two)).toEqual({ messageId: 9, channel: inputGroup });
    cache.delete(2);
    expect(cache.getSeen(two)).toBeUndefined();
    cache.clear();
    expect(cache.getSeen(three)).toBeUndefined();
    const off = new EntityCache(false);
    off.addSeen(one, 1);
    expect(off.getSeen(one)).toBeUndefined();
});
