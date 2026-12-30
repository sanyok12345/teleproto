import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { ChatAction, type ChatActionEvent } from "../../teleproto/events";

const id = (value: number) => bigInt(value);
const member = new Api.ChatParticipant({ userId: id(7), inviterId: id(8), date: 1 });
const photo = new Api.PhotoEmpty({ id: id(5) });
const FLAGS = ["userJoined", "userAdded", "userLeft", "userKicked", "created", "newTitle", "newPhoto", "photoDeleted", "newPin", "unpin"] as const;

const inChat = (fields: object) => new Api.UpdateChatParticipant({ chatId: id(3), date: 1, actorId: id(8), userId: id(7), qts: 1, ...fields });
const service = (action: Api.TypeMessageAction, fields: object = {}) => {
    const message = new Api.MessageService({ id: 1, peerId: new Api.PeerChat({ chatId: id(3) }), fromId: new Api.PeerUser({ userId: id(8) }), date: 1, action, ...fields });
    return new Api.UpdateNewMessage({ message, pts: 1, ptsCount: 1 });
};
const build = (update: Api.TypeUpdate) => new ChatAction({}).build(update);
const factsOf = (event: ChatActionEvent) => {
    const { userIds, addedBy, kickedBy, pinnedMessageIds, chatId } = event;
    return { is: FLAGS.filter((flag) => event[flag]), users: userIds.map(Number), by: [addedBy, kickedBy].map((user) => user && Number(user)), pins: pinnedMessageIds, chat: Number(chatId) };
};

test.each<[string, Api.TypeUpdate, object]>([
    ["added", new Api.UpdateChatParticipantAdd({ chatId: id(3), userId: id(7), inviterId: id(8), date: 1, version: 1 }), { is: ["userAdded"], users: [7], by: [8, undefined] }],
    ["deleted", new Api.UpdateChatParticipantDelete({ chatId: id(3), userId: id(7), version: 1 }), { is: ["userKicked"], users: [7] }],
    ["joined", inChat({ newParticipant: member }), { is: ["userJoined"], users: [7], by: [8, undefined] }],
    ["kicked", inChat({ prevParticipant: member }), { is: ["userKicked"], users: [7], by: [undefined, 8] }],
    ["changed", inChat({ prevParticipant: member, newParticipant: member }), { is: [], users: [7] }],
    ["pinned", new Api.UpdatePinnedMessages({ pinned: true, peer: new Api.PeerChat({ chatId: id(3) }), messages: [5, 6], pts: 1, ptsCount: 1 }), { is: ["newPin"], pins: [5, 6] }],
    ["unpinned", new Api.UpdatePinnedMessages({ pinned: false, peer: new Api.PeerChat({ chatId: id(3) }), messages: [5], pts: 1, ptsCount: 1 }), { is: ["unpin"], pins: [5] }],
    ["group created", service(new Api.MessageActionChatCreate({ title: "New", users: [id(7), id(6)] })), { is: ["created", "newTitle"], users: [7, 6] }],
    ["channel created", service(new Api.MessageActionChannelCreate({ title: "New" })), { is: ["created", "newTitle"] }],
    ["renamed", service(new Api.MessageActionChatEditTitle({ title: "New" })), { is: ["newTitle"] }],
    ["new photo", service(new Api.MessageActionChatEditPhoto({ photo })), { is: ["newPhoto"] }],
    ["no photo", service(new Api.MessageActionChatDeletePhoto()), { is: ["photoDeleted"] }],
    ["invited", service(new Api.MessageActionChatAddUser({ users: [id(7)] })), { is: ["userAdded"], users: [7], by: [8, undefined] }],
    ["removed", service(new Api.MessageActionChatDeleteUser({ userId: id(7) })), { is: ["userKicked"], users: [7], by: [undefined, 8] }],
    ["left", service(new Api.MessageActionChatDeleteUser({ userId: id(8) })), { is: ["userLeft"], users: [8] }],
    ["joined by link", service(new Api.MessageActionChatJoinedByLink({ inviterId: id(6) })), { is: ["userJoined"], users: [8], by: [6, undefined] }],
    ["joined by request", service(new Api.MessageActionChatJoinedByRequest()), { is: ["userJoined"], users: [8] }],
    ["pin message", service(new Api.MessageActionPinMessage(), { replyTo: new Api.MessageReplyHeader({ replyToMsgId: 5 }) }), { is: ["newPin"], pins: [5] }],
])("a chat action: %s", (_, update, expected) => {
    expect(factsOf(build(update)!)).toEqual({ users: [], by: [undefined, undefined], pins: [], chat: -3, ...expected });
});

test("other service messages and updates are no chat actions", () => {
    const others = [service(new Api.MessageActionHistoryClear()), new Api.UpdateUserTyping({ userId: id(7), action: new Api.SendMessageTypingAction() })];
    expect(others.map(build)).toEqual([undefined, undefined]);
});
