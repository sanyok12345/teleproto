import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { UserUpdate, type UserUpdateEvent } from "../../teleproto/events";

const id = (value: number) => bigInt(value);
const FLAGS = ["online", "offline", "recently", "withinWeeks", "withinMonths", "typing", "cancel", "recording", "uploading", "audio", "video", "round", "photo", "document", "geo", "contact", "playing", "sticker"] as const;
const flagsOf = (event: UserUpdateEvent) => FLAGS.filter((flag) => event[flag]);
const build = (update: Api.TypeUpdate) => new UserUpdate({}).build(update)!;
const progress = 40;

test.each<[Api.TypeUserStatus, string[]]>([
    [new Api.UserStatusOnline({ expires: 60 }), ["online"]],
    [new Api.UserStatusOffline({ wasOnline: 30 }), ["offline"]],
    [new Api.UserStatusRecently({}), ["recently"]],
    [new Api.UserStatusLastWeek({}), ["withinWeeks"]],
    [new Api.UserStatusLastMonth({}), ["withinMonths"]],
    [new Api.UserStatusEmpty(), []],
])("the status %o", (status, flags) => {
    const event = build(new Api.UpdateUserStatus({ userId: id(7), status }));
    expect([flagsOf(event), event.typing, event.uploadProgress]).toEqual([flags, undefined, undefined]);
    expect([event.until?.getTime(), event.lastSeen?.getTime()]).toEqual([event.online ? 60_000 : undefined, event.offline ? 30_000 : undefined]);
});

test.each<[Api.TypeSendMessageAction, string[], number?]>([
    [new Api.SendMessageTypingAction(), ["typing"]],
    [new Api.SendMessageCancelAction(), ["cancel"]],
    [new Api.SendMessageRecordAudioAction(), ["recording", "audio"]],
    [new Api.SendMessageRecordRoundAction(), ["recording", "round"]],
    [new Api.SendMessageUploadVideoAction({ progress }), ["uploading", "video"], progress],
    [new Api.SendMessageUploadPhotoAction({ progress }), ["uploading", "photo"], progress],
    [new Api.SendMessageUploadDocumentAction({ progress }), ["uploading", "document"], progress],
    [new Api.SendMessageHistoryImportAction({ progress }), []],
    [new Api.SendMessageChooseStickerAction(), ["sticker"]],
])("the action %o", (action, flags, uploaded) => {
    const event = build(new Api.UpdateUserTyping({ userId: id(7), action }));
    expect([flagsOf(event), event.online, event.uploadProgress]).toEqual([flags, undefined, uploaded]);
});

test("a user update knows its user and chat and is filtered by the user", () => {
    const action = new Api.SendMessageTypingAction();
    const events = [
        new Api.UpdateUserTyping({ userId: id(7), action }),
        new Api.UpdateChatUserTyping({ chatId: id(3), fromId: new Api.PeerUser({ userId: id(7) }), action }),
        new Api.UpdateChannelUserTyping({ channelId: id(4), fromId: new Api.PeerChannel({ channelId: id(4) }), action }),
    ].map(build);
    expect(events.map(({ userId, chatId }) => [Number(userId), Number(chatId)])).toEqual([[7, 7], [7, -3], [0, -1000000000004]]);
    const passing = (blacklistChats: boolean) => {
        const builder = Object.assign(new UserUpdate({ blacklistChats }), { chats: ["7"] });
        return events.map((event) => !!builder.filter(event));
    };
    expect([passing(false), passing(true)]).toEqual([[true, true, false], [false, false, true]]);
});
