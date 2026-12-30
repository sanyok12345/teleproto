import { Api } from "../tl";
import type { Entity, EntityLike } from "../define";
import { chatPeerOf, EventBuilder, EventCommonSender, fetchUser } from "./common";
import { getMarkedId } from "../Utils";
import bigInt = require("big-integer");

export interface UserUpdateInterface {
    /**
     * Filter by users. Only updates from these users will be handled.
     */
    chats?: EntityLike[];
    /**
     * Whether to treat the chats as a blacklist instead of whitelist.
     */
    blacklistChats?: boolean;
    /**
     * A callable function that should accept the event as input
     * and return a value indicating whether the event should be dispatched.
     */
    func?: CallableFunction;
}

type TypingUpdate =
    | Api.UpdateUserTyping
    | Api.UpdateChatUserTyping
    | Api.UpdateChannelUserTyping;

type UserUpdateType = Api.UpdateUserStatus | TypingUpdate;

function isOneOf(value: object | undefined, ...kinds: Function[]): boolean | undefined {
    return value ? kinds.some((kind) => value instanceof kind) : undefined;
}

function isUpload(action?: Api.TypeSendMessageAction) {
    return (
        action instanceof Api.SendMessageUploadVideoAction ||
        action instanceof Api.SendMessageUploadAudioAction ||
        action instanceof Api.SendMessageUploadPhotoAction ||
        action instanceof Api.SendMessageUploadDocumentAction ||
        action instanceof Api.SendMessageUploadRoundAction
    );
}

/**
 * Occurs whenever a user goes online, starts typing, etc.
 *
 * @example
 * ```ts
 * client.addEventHandler((event: UserUpdateEvent) => {
 *     if (event.online) {
 *         console.log(`${event.userId} is now online!`);
 *     }
 *     if (event.typing) {
 *         console.log(`${event.userId} is typing...`);
 *     }
 * }, new UserUpdate({}));
 * ```
 */
export class UserUpdate extends EventBuilder {
    constructor(params: UserUpdateInterface = {}) {
        super(params);
    }

    build(update: Api.TypeUpdate): UserUpdateEvent | undefined {
        const isAboutUser =
            update instanceof Api.UpdateUserStatus ||
            update instanceof Api.UpdateUserTyping ||
            update instanceof Api.UpdateChatUserTyping ||
            update instanceof Api.UpdateChannelUserTyping;
        return isAboutUser ? new UserUpdateEvent(update) : undefined;
    }

    filter(event: UserUpdateEvent): UserUpdateEvent | undefined {
        if (this.chats) {
            const inside = this.chats.includes(event.userId.toString());
            if (inside === !!this.blacklistChats) return undefined;
        }
        if (this.func && !this.func(event)) return undefined;
        return event;
    }
}

/**
 * Represents a user update event (status change or typing action).
 */
export class UserUpdateEvent extends EventCommonSender {
    _eventName = "UserUpdate";

    originalUpdate: (UserUpdateType) & { _entities?: Map<string, Entity> };
    private _status?: Api.TypeUserStatus;
    private _action?: Api.TypeSendMessageAction;
    private _userId: bigInt.BigInteger;
    private _chatId?: bigInt.BigInteger;

    constructor(update: UserUpdateType) {
        super({ chatPeer: chatPeerOf(update) });
        this.originalUpdate = update;
        if ("userId" in update) this._userId = update.userId;
        else this._userId = update.fromId instanceof Api.PeerUser ? update.fromId.userId : bigInt.zero;
        this._senderId = "userId" in update ? update.userId : getMarkedId(update.fromId);
        if (update instanceof Api.UpdateUserStatus) this._status = update.status;
        else this._action = update.action;
        if (update instanceof Api.UpdateChatUserTyping) this._chatId = update.chatId;
        if (update instanceof Api.UpdateChannelUserTyping) this._chatId = update.channelId;
    }

    /**
     * The ID of the user whose status/action changed.
     */
    get userId(): bigInt.BigInteger {
        return this._userId;
    }

    /**
     * The raw status object (if this is a status update).
     */
    get status(): Api.TypeUserStatus | undefined {
        return this._status;
    }

    /**
     * The raw action object (if this is a typing/action update).
     */
    get action(): Api.TypeSendMessageAction | undefined {
        return this._action;
    }

    /**
     * Whether the user is currently online.
     */
    get online(): boolean | undefined {
        return isOneOf(this._status, Api.UserStatusOnline);
    }

    /**
     * Whether the user went offline.
     */
    get offline(): boolean | undefined {
        return isOneOf(this._status, Api.UserStatusOffline);
    }

    /**
     * When the user's online status expires (if online).
     */
    get until(): Date | undefined {
        if (this._status instanceof Api.UserStatusOnline) {
            return new Date(this._status.expires * 1000);
        }
        return undefined;
    }

    /**
     * When the user was last seen (if offline).
     */
    get lastSeen(): Date | undefined {
        if (this._status instanceof Api.UserStatusOffline) {
            return new Date(this._status.wasOnline * 1000);
        }
        return undefined;
    }

    /**
     * Whether the user was seen recently.
     */
    get recently(): boolean | undefined {
        return isOneOf(this._status, Api.UserStatusRecently);
    }

    /**
     * Whether the user was seen within the last week.
     */
    get withinWeeks(): boolean | undefined {
        return isOneOf(this._status, Api.UserStatusLastWeek);
    }

    /**
     * Whether the user was seen within the last month.
     */
    get withinMonths(): boolean | undefined {
        return isOneOf(this._status, Api.UserStatusLastMonth);
    }

    /**
     * Whether the user is typing a message.
     */
    get typing(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageTypingAction);
    }

    /**
     * Whether the user cancelled the action.
     */
    get cancel(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageCancelAction);
    }

    /**
     * Whether the user is recording something (audio, video, or round).
     */
    get recording(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageRecordVideoAction, Api.SendMessageRecordAudioAction, Api.SendMessageRecordRoundAction);
    }

    /**
     * Whether the user is uploading something.
     */
    get uploading(): boolean | undefined {
        return this._action ? isUpload(this._action) : undefined;
    }

    /**
     * Whether the user is recording or sending audio.
     */
    get audio(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageRecordAudioAction, Api.SendMessageUploadAudioAction);
    }

    /**
     * Whether the user is recording or sending video.
     */
    get video(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageRecordVideoAction, Api.SendMessageUploadVideoAction);
    }

    /**
     * Whether the user is recording or sending a round video.
     */
    get round(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageRecordRoundAction, Api.SendMessageUploadRoundAction);
    }

    /**
     * Whether the user is uploading a photo.
     */
    get photo(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageUploadPhotoAction);
    }

    /**
     * Whether the user is uploading a document.
     */
    get document(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageUploadDocumentAction);
    }

    /**
     * Whether the user is sending a geo location.
     */
    get geo(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageGeoLocationAction);
    }

    /**
     * Whether the user is choosing a contact to share.
     */
    get contact(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageChooseContactAction);
    }

    /**
     * Whether the user is playing a game.
     */
    get playing(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageGamePlayAction);
    }

    /**
     * Whether the user is choosing a sticker.
     */
    get sticker(): boolean | undefined {
        return isOneOf(this._action, Api.SendMessageChooseStickerAction);
    }

    /**
     * Upload progress (0-100) if uploading, otherwise undefined.
     */
    get uploadProgress(): number | undefined {
        return isUpload(this._action) ? this._action.progress : undefined;
    }

    /**
     * Fetches the User entity for this event.
     */
    async getUser(): Promise<Api.User | undefined> {
        return fetchUser(this._client, this._userId);
    }

    /**
     * Gets the InputUser for this event.
     */
    async getInputUser(): Promise<Api.InputUser | Api.InputPeerUser | undefined> {
        if (!this._client) return undefined;
        try {
            return await this._client.getInputEntity(
                new Api.PeerUser({ userId: this._userId })
            ) as Api.InputUser | Api.InputPeerUser;
        } catch {
            return undefined;
        }
    }
}
