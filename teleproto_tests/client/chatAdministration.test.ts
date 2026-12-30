import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { answering, inputChannel, inputChat, inputUser, message, updates } from "./answering";

const member = inputUser(9);
const channel = new Api.Channel({ id: bigInt(5), accessHash: bigInt(1), title: "new", photo: new Api.ChatPhotoEmpty(), date: 1 });
const chat = new Api.Chat({ id: bigInt(8), title: "new", photo: new Api.ChatPhotoEmpty(), participantsCount: 1, date: 1, version: 1 });

test("somebody is kicked from a channel with a ban that is lifted again", async () => {
    vi.useFakeTimers();
    const { client, requests } = answering();
    const kicking = client.kickParticipant(inputChannel(5), member);
    await vi.advanceTimersByTimeAsync(499);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await kicking;
    vi.useRealTimers();
    expect(requests.map(({ participant, bannedRights }) => [participant, bannedRights.viewMessages])).toEqual([[member, true], [member, undefined]]);
});

test("one leaves a channel oneself, and others are removed from a small group", async () => {
    const { client, names } = answering();
    await client.kickParticipant(inputChannel(5), "me");
    await client.kickParticipant(inputChat(8), member);
    expect(names()).toEqual(["channels.LeaveChannel", "messages.DeleteChatUser"]);
    await expect(client.kickParticipant(member, member)).rejects.toThrow("You must pass either a channel or a chat");
});

test("admin rights are given one by one in a channel, all or none in a small group", async () => {
    const { client, requests } = answering();
    await client.editAdmin(inputChannel(5), member, { banUsers: true, rank: "boss" });
    await client.editAdmin(inputChannel(5), member, new Api.ChatAdminRights({ addAdmins: true }));
    expect(requests.map(({ adminRights, rank }) => [adminRights.banUsers, adminRights.addAdmins, rank])).toEqual([[true, undefined, "boss"], [undefined, true, undefined]]);
    await client.editAdmin(inputChat(8), member, { banUsers: true });
    await client.editAdmin(inputChat(8), member, { banUsers: false, rank: "boss" });
    expect(requests.slice(2).map(({ chatId, isAdmin }) => [chatId.toString(), isAdmin])).toEqual([["8", true], ["8", false]]);
});

test("a new channel or chat is taken out of the answer", async () => {
    const { client, requests } = answering((request) =>
        request instanceof Api.messages.CreateChat ? new Api.messages.InvitedUsers({ updates: updates([], [chat]), missingInvitees: [] }) : updates([], [chat, channel])
    );
    expect(await client.createChannel({ title: "new", megagroup: true })).toBe(channel);
    expect(requests[0]).toMatchObject({ megagroup: true, broadcast: false, about: "" });
    expect(await client.createChat({ title: "new", users: [member, "me"] })).toEqual({ chat, missingInvitees: [] });
    expect(requests[1].users).toEqual([member, new Api.InputPeerSelf()]);
    const silent = answering((request) => (request instanceof Api.messages.CreateChat ? new Api.messages.InvitedUsers({ updates: updates(), missingInvitees: [] }) : updates()));
    await expect(silent.client.createChannel({ title: "new" })).rejects.toThrow("Could not find the created channel in the response");
    await expect(silent.client.createChat({ title: "new", users: [] })).rejects.toThrow("Could not find the created chat in the response");
});

test("the admin log is read from the oldest event of each page on, with usable messages", async () => {
    const event = (id: number, action: Api.TypeChannelAdminLogEventAction) => new Api.ChannelAdminLogEvent({ id: bigInt(id), date: 1, userId: bigInt(9), action });
    const edited = message(3);
    const edit = new Api.ChannelAdminLogEventActionEditMessage({ prevMessage: message(3), newMessage: edited });
    const all = Array.from({ length: 130 }, (_, i) => event(500 - i, i ? new Api.ChannelAdminLogEventActionParticipantJoin() : edit));
    const { client, requests } = answering((request) => {
        const from = Number(request.maxId) ? 501 - Number(request.maxId) : 0;
        return new Api.channels.AdminLogResults({ events: all.slice(from, from + request.limit), chats: [], users: [] });
    });
    expect(await client.getAdminLog(inputChannel(5), { edit: true, admins: ["me"] })).toHaveLength(130);
    expect(requests.map(({ maxId, limit }) => [Number(maxId), limit])).toEqual([[0, 100], [401, 100]]);
    expect([requests[0].eventsFilter.edit, requests[0].admins]).toEqual([true, [new Api.InputPeerSelf()]]);
    expect(edited.client).toBe(client);
});

test("somebody is removed from a small group by any name the client can resolve", async () => {
    const { client, requests } = answering();
    client.getInputEntity = async (entity) => (entity === "somebody" ? member : inputChat(8));
    await client.kickParticipant("group", "somebody");
    expect([requests[0].chatId.toString(), requests[0].userId]).toEqual(["8", member]);
});
