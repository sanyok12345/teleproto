import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { answering, inputUser, message, user } from "./answering";

type Row = { dialog: Api.TypeDialog; user?: Api.TypeUser; chat?: Api.TypeChat; message?: Api.TypeMessage };
const settings = new Api.PeerNotifySettings({});
const dialogOf = (peer: Api.TypePeer, topMessage: number) =>
    new Api.Dialog({
        peer, topMessage, readInboxMaxId: 0, readOutboxMaxId: 0, unreadCount: 0, unreadMentionsCount: 0, unreadReactionsCount: 0, unreadPollVotesCount: 0, notifySettings: settings,
    });
const person = (id: number, date = 1000): Row => {
    const peerId = new Api.PeerUser({ userId: bigInt(id) });
    return { dialog: dialogOf(peerId, 5000 - id), user: user(id), message: message(5000 - id, { peerId, date }) };
};
const group = (id: number, fields: object = {}): Row => ({
    dialog: dialogOf(new Api.PeerChat({ chatId: bigInt(id) }), 1),
    chat: new Api.Chat({ id: bigInt(id), title: `chat ${id}`, photo: new Api.ChatPhotoEmpty(), participantsCount: 1, date: 1, version: 1, ...fields }),
});
const community = (id: number): Row => ({
    dialog: new Api.DialogCommunity({ communityId: bigInt(id), notifySettings: settings }),
    chat: new Api.Community({ id: bigInt(id), accessHash: bigInt(1), title: `community ${id}`, photo: new Api.ChatPhotoEmpty(), date: 1 }),
});
const page = (rows: Row[], count?: number) => {
    const pick = <K extends keyof Row>(key: K) => rows.flatMap((row) => row[key] ?? []) as NonNullable<Row[K]>[];
    const fields = { dialogs: pick("dialog"), messages: pick("message"), users: pick("user"), chats: pick("chat") };
    return count === undefined ? new Api.messages.Dialogs(fields) : new Api.messages.DialogsSlice({ ...fields, count });
};
const people = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => person(from + i));
const titlesOf = async (client: TelegramClient, params: Parameters<TelegramClient["getDialogs"]>[0]) =>
    Array.from(await client.getDialogs(params), ({ title }) => title);

test("dialogs are read page by page, from the last one of each page on", async () => {
    const pages = [page(people(2, 102), 130), page([person(101), ...people(102, 132)], 130)];
    const { client, requests } = answering(() => pages.shift());
    const dialogs = await client.getDialogs({});
    expect([dialogs.length, dialogs.total, dialogs[0].title, dialogs[129].title]).toEqual([130, 130, "user 2", "user 131"]);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ offsetId: 4899, offsetDate: 1000, offsetPeer: inputUser(101), excludePinned: true });
});

test("a server that repeats its page ends the reading", async () => {
    const { client, requests } = answering(() => page(people(2, 102), 500));
    expect(await client.getDialogs({})).toHaveLength(100);
    expect(requests).toHaveLength(2);
});

test("dialogs asked for at the same time are different ones", async () => {
    const { client } = answering(() => page(people(2, 7)));
    const dialogs = client.iterDialogs({})[Symbol.asyncIterator]();
    const asked = await Promise.all([dialogs.next(), dialogs.next(), dialogs.next()]);
    expect(new Set(asked.map(({ value }) => value?.title)).size).toBe(3);
});

test("archive rows, communities, migrated chats and dialogs without a chat are left out", async () => {
    const folder = new Api.Folder({ id: 1, title: "Archive" });
    const archive = new Api.DialogFolder({
        folder, peer: new Api.PeerUser({ userId: bigInt(2) }), topMessage: 1, unreadMutedPeersCount: 0, unreadUnmutedPeersCount: 0, unreadMutedMessagesCount: 0, unreadUnmutedMessagesCount: 0,
    });
    const migrated = group(12, { migratedTo: new Api.InputChannel({ channelId: bigInt(7), accessHash: bigInt(1) }) });
    const rows = [{ dialog: archive }, person(2), community(30), group(11), migrated, { dialog: group(13).dialog }];
    const { client } = answering(() => page(rows));
    expect(await titlesOf(client, {})).toEqual(["user 2", "chat 11", "chat 12"]);
    expect(await titlesOf(client, { ignoreMigrated: true, includeCommunities: true })).toEqual(["user 2", "community 30", "chat 11"]);
});

test("with an offset date only dialogs with an older last message are read", async () => {
    const { client, requests } = answering(() => page([person(2, 2000), person(3, 1500), group(11)]));
    expect(await titlesOf(client, { offsetDate: 1500 })).toEqual(["user 3"]);
    expect(requests[0].offsetDate).toBe(1500);
});

test("a page of nothing but pinned communities is followed by the dialogs that are not pinned", async () => {
    const pages = [page([community(30), community(31)], 5), page([person(2)], 5)];
    const { client, requests } = answering(() => pages.shift());
    expect(await titlesOf(client, { limit: 2 })).toEqual(["user 2"]);
    expect(requests.map(({ excludePinned }) => excludePinned)).toEqual([false, true]);
});

test("a message that cannot be read is reported and does not end the reading", async () => {
    const broken = new Api.MessageService({ id: 4998, peerId: new Api.PeerUser({ userId: bigInt(2) }), date: 1, action: new Api.MessageActionChatAddUser({}) });
    const { client } = answering(() => page([{ ...person(2), message: broken }]));
    const error = vi.spyOn(client._log, "error").mockImplementation(() => {});
    client._errorHandler = vi.fn(async () => {});
    expect(await titlesOf(client, {})).toEqual(["user 2"]);
    expect(error).toHaveBeenCalledWith("Got error while trying to finish init message with id 4998", expect.any(TypeError));
    expect(client._errorHandler).toHaveBeenCalledTimes(1);
});

test("channels not heard from yet start where the dialogs show them", async () => {
    const id = bigInt(7);
    const channel: Row = {
        dialog: Object.assign(dialogOf(new Api.PeerChannel({ channelId: id }), 9), { pts: 50 }),
        chat: new Api.Channel({ id, accessHash: id, title: "channel", photo: new Api.ChatPhotoEmpty(), date: 1 }),
    };
    const { client } = answering(() => page([channel, person(3)]));
    client.updateManager.start();
    client.updateManager.state = { pts: 1, qts: 1, date: 1, seq: 1 };
    await client.getDialogs({});
    expect([client.updateManager.channelPts("7"), client.updateManager.channelPts("3")]).toEqual([50, undefined]);
    client.updateManager.stop();
});
