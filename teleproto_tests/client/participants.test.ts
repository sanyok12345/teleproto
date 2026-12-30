import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { answering, inputChannel, inputChat, user } from "./answering";

const members = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => user(from + i, { username: `name${from + i}` }));
const page = (users: Api.User[], count: number) =>
    new Api.channels.ChannelParticipants({ count, participants: users.map(({ id }) => new Api.ChannelParticipant({ userId: id, date: 1 })), chats: [], users });
const fullChannel = new Api.messages.ChatFull({ fullChat: new Api.ChannelFull({ id: bigInt(5), about: "", participantsCount: 250 }), chats: [], users: [] });
const fullChat = (participants: Api.TypeChatParticipants, users: Api.TypeUser[] = []) =>
    new Api.messages.ChatFull({
        fullChat: new Api.ChatFull({ id: bigInt(8), about: "", participants, notifySettings: new Api.PeerNotifySettings({}) }), chats: [], users,
    });

function supergroup() {
    const everybody = members(1, 251);
    return answering((request) =>
        request instanceof Api.channels.GetFullChannel ? fullChannel : page(everybody.slice(request.offset, request.offset + request.limit), 250)
    );
}
const idsOf = async (client: TelegramClient, entity: Api.TypeInputPeer, params = {}) =>
    Array.from(await client.getParticipants(entity, params), ({ id }) => id.toString());

test("the members of a channel are read page by page, with their total", async () => {
    const { client, requests, names } = supergroup();
    const read = await client.getParticipants(inputChannel(5), {});
    expect([read.length, read.total, read[0].participant?.className]).toEqual([250, 250, "ChannelParticipant"]);
    expect(names()).toEqual(["channels.GetFullChannel", ...Array(3).fill("channels.GetParticipants")]);
    expect(requests.slice(1).map(({ offset }) => offset)).toEqual([0, 200, 250]);
});

test("Telegram searches the names in a channel, unless another filter is given", async () => {
    const { client, requests } = supergroup();
    await client.getParticipants(inputChannel(5), { search: "Ann", limit: 1, showTotal: false });
    expect(requests[0].filter).toMatchObject({ className: "ChannelParticipantsSearch", q: "Ann" });
    const filter = Api.ChannelParticipantsBanned as never;
    expect(await idsOf(client, inputChannel(5), { search: "NAME77", filter, showTotal: false })).toEqual(["77"]);
    expect(requests[1].filter).toMatchObject({ className: "ChannelParticipantsBanned", q: "" });
});

test("a small group gives all its members at once, or none if they are hidden", async () => {
    const users = members(1, 4);
    const chatId = bigInt(8);
    const participants = users.map(({ id }) => new Api.ChatParticipant({ userId: id, inviterId: bigInt(1), date: 1 }));
    const open = answering(() => fullChat(new Api.ChatParticipants({ chatId, participants, version: 1 }), users));
    expect(await idsOf(open.client, inputChat(8))).toEqual(["1", "2", "3"]);
    expect(await idsOf(open.client, inputChat(8), { search: "user 2" })).toEqual(["2"]);
    expect(open.names()).toEqual(["messages.GetFullChat", "messages.GetFullChat"]);
    const hidden = answering(() => fullChat(new Api.ChatParticipantsForbidden({ chatId })));
    const nobody = await hidden.client.getParticipants(inputChat(8), {});
    expect([nobody.length, nobody.total]).toEqual([0, 0]);
});
