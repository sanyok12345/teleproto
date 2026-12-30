import { Api } from "../tl";
import type { Entity, EntityLike } from "../define";
import { chatPeerOf, EventBuilder, EventCommon, fetchMessages } from "./common";
import bigInt from "big-integer";

export interface ChatActionInterface {
    /**
     * Filter by chats.
     */
    chats?: EntityLike[];
    /**
     * Whether to treat the chats as a blacklist.
     */
    blacklistChats?: boolean;
    /**
     * Custom filter function.
     */
    func?: CallableFunction;
}

type ChatActionUpdate =
    | Api.UpdateChatParticipantAdd
    | Api.UpdateChatParticipantDelete
    | Api.UpdateChatParticipant
    | Api.UpdateChannelParticipant
    | Api.UpdatePinnedMessages
    | Api.UpdatePinnedChannelMessages
    | Api.UpdateNewMessage
    | Api.UpdateNewChannelMessage;

type ParticipantUpdate = Api.UpdateChatParticipant | Api.UpdateChannelParticipant;

const CHAT_ACTIONS = new Set<Api.TypeMessageAction["className"]>([
    "MessageActionChatCreate",
    "MessageActionChannelCreate",
    "MessageActionChatEditTitle",
    "MessageActionChatEditPhoto",
    "MessageActionChatDeletePhoto",
    "MessageActionChatAddUser",
    "MessageActionChatDeleteUser",
    "MessageActionChatJoinedByLink",
    "MessageActionChatJoinedByRequest",
    "MessageActionPinMessage",
]);

function isParticipantUpdate(update: Api.TypeUpdate): update is ParticipantUpdate {
    return update instanceof Api.UpdateChatParticipant || update instanceof Api.UpdateChannelParticipant;
}

function isArrival({ prevParticipant, newParticipant }: ParticipantUpdate): boolean {
    return !prevParticipant && !!newParticipant;
}

function isDeparture({ prevParticipant, newParticipant }: ParticipantUpdate): boolean {
    return !!prevParticipant && !newParticipant;
}

/**
 * Occurs on chat actions: user joined/left/kicked, title/photo changed,
 * messages pinned, chat created, etc.
 *
 * @example
 * ```ts
 * client.addEventHandler((event: ChatActionEvent) => {
 *     if (event.userJoined) {
 *         console.log(`User ${event.userId} joined!`);
 *     }
 *     if (event.userLeft) {
 *         console.log(`User ${event.userId} left`);
 *     }
 *     if (event.newTitle) {
 *         console.log(`New title: ${event.newTitle}`);
 *     }
 *     if (event.newPin) {
 *         console.log(`Message pinned: ${event.pinnedMessageIds}`);
 *     }
 * }, new ChatAction({}));
 * ```
 */
export class ChatAction extends EventBuilder {
    constructor(params: ChatActionInterface = {}) {
        super(params);
    }

    build(update: Api.TypeUpdate): ChatActionEvent | undefined {
        if (update instanceof Api.UpdateNewMessage || update instanceof Api.UpdateNewChannelMessage) {
            const { message } = update;
            if (!(message instanceof Api.MessageService) || !message.action) return undefined;
            return CHAT_ACTIONS.has(message.action.className) ? new ChatActionEvent(update, message) : undefined;
        }
        const isAboutChat =
            isParticipantUpdate(update) ||
            update instanceof Api.UpdateChatParticipantAdd ||
            update instanceof Api.UpdateChatParticipantDelete ||
            update instanceof Api.UpdatePinnedMessages ||
            update instanceof Api.UpdatePinnedChannelMessages;
        return isAboutChat ? new ChatActionEvent(update) : undefined;
    }
}

function departureOf({ originalUpdate, actionMessage }: ChatActionEvent): { userId: bigInt.BigInteger; actorId: bigInt.BigInteger } | undefined {
    const { action, fromId } = actionMessage ?? {};
    if (action instanceof Api.MessageActionChatDeleteUser && fromId instanceof Api.PeerUser) {
        return { userId: action.userId, actorId: fromId.userId };
    }
    return isParticipantUpdate(originalUpdate) && isDeparture(originalUpdate) ? originalUpdate : undefined;
}

export class ChatActionEvent extends EventCommon {
    _eventName = "ChatAction";

    originalUpdate: ChatActionUpdate & { _entities?: Map<string, Entity> };
    private _actionMessage?: Api.MessageService;
    private _addedBy?: bigInt.BigInteger;
    private _kickedBy?: bigInt.BigInteger;
    private _userIds: bigInt.BigInteger[];
    private _newTitle?: string;
    private _newPhoto?: Api.TypePhoto;
    private _pinnedIds: number[];
    private _pinned: boolean;
    private _created: boolean;

    constructor(update: ChatActionUpdate, actionMessage?: Api.MessageService) {
        super({ chatPeer: chatPeerOf(update) ?? actionMessage?.peerId });
        this.originalUpdate = update;
        this._actionMessage = actionMessage;
        this._userIds = [];
        this._pinnedIds = [];
        this._pinned = false;
        this._created = false;
        this._parseUpdate(update, actionMessage);
    }

    private _parseUpdate(update: ChatActionUpdate, actionMessage?: Api.MessageService) {
        if (update instanceof Api.UpdateChatParticipantAdd || update instanceof Api.UpdateChatParticipantDelete) {
            this._userIds = [update.userId];
        }
        if (update instanceof Api.UpdateChatParticipantAdd) this._addedBy = update.inviterId;
        if (isParticipantUpdate(update)) {
            this._userIds = [update.userId];
            if (isArrival(update)) this._addedBy = update.actorId;
            if (isDeparture(update)) this._kickedBy = update.actorId;
        }
        if (update instanceof Api.UpdatePinnedMessages || update instanceof Api.UpdatePinnedChannelMessages) {
            this._pinnedIds = update.messages;
            this._pinned = update.pinned ?? true;
        }
        if (actionMessage) this.readAction(actionMessage);
    }

    private readAction({ action, fromId, replyTo }: Api.MessageService) {
        const senderId = fromId instanceof Api.PeerUser ? fromId.userId : undefined;
        switch (action?.className) {
            case "MessageActionChatCreate":
                this._created = true;
                this._newTitle = action.title;
                this._userIds = action.users;
                break;
            case "MessageActionChannelCreate":
                this._created = true;
                this._newTitle = action.title;
                break;
            case "MessageActionChatEditTitle":
                this._newTitle = action.title;
                break;
            case "MessageActionChatEditPhoto":
                this._newPhoto = action.photo;
                break;
            case "MessageActionChatAddUser":
                this._userIds = action.users;
                if (senderId) this._addedBy = senderId;
                break;
            case "MessageActionChatDeleteUser":
                this._userIds = [action.userId];
                if (senderId && !action.userId.eq(senderId)) this._kickedBy = senderId;
                break;
            case "MessageActionChatJoinedByLink":
                if (senderId) this._userIds = [senderId];
                this._addedBy = action.inviterId;
                break;
            case "MessageActionChatJoinedByRequest":
                if (senderId) this._userIds = [senderId];
                break;
            case "MessageActionPinMessage":
                if (replyTo?.replyToMsgId !== undefined) this._pinnedIds = [replyTo.replyToMsgId];
                this._pinned = true;
                break;
        }
    }

    /**
     * The service message that triggered this event (if any).
     */
    get actionMessage(): Api.MessageService | undefined {
        return this._actionMessage;
    }

    /**
     * True if a user joined the chat.
     */
    get userJoined(): boolean {
        const action = this._actionMessage?.action;
        return (
            action instanceof Api.MessageActionChatJoinedByLink ||
            action instanceof Api.MessageActionChatJoinedByRequest ||
            (isParticipantUpdate(this.originalUpdate) && isArrival(this.originalUpdate))
        );
    }

    /**
     * True if a user was added by someone else.
     */
    get userAdded(): boolean {
        return (
            this._actionMessage?.action instanceof Api.MessageActionChatAddUser ||
            this.originalUpdate instanceof Api.UpdateChatParticipantAdd
        );
    }

    /**
     * True if a user left the chat.
     */
    get userLeft(): boolean {
        const departure = departureOf(this);
        return !!departure && departure.userId.eq(departure.actorId);
    }

    /**
     * True if a user was kicked/banned.
     */
    get userKicked(): boolean {
        const departure = departureOf(this);
        if (departure) return !departure.userId.eq(departure.actorId);
        return this.originalUpdate instanceof Api.UpdateChatParticipantDelete;
    }

    /**
     * The user IDs affected by this action.
     */
    get userIds(): bigInt.BigInteger[] {
        return this._userIds;
    }

    /**
     * The first user ID (convenience getter).
     */
    get userId(): bigInt.BigInteger | undefined {
        return this._userIds.length > 0 ? this._userIds[0] : undefined;
    }

    /**
     * The user ID who added someone (if applicable).
     */
    get addedBy(): bigInt.BigInteger | undefined {
        return this._addedBy;
    }

    /**
     * The user ID who kicked someone (if applicable).
     */
    get kickedBy(): bigInt.BigInteger | undefined {
        return this._kickedBy;
    }

    /**
     * True if this is a new chat/channel creation.
     */
    get created(): boolean {
        return this._created;
    }

    /**
     * The new chat title (if changed).
     */
    get newTitle(): string | undefined {
        return this._newTitle;
    }

    /**
     * True if the chat photo was changed.
     */
    get newPhoto(): boolean {
        return (
            this._newPhoto !== undefined ||
            this._actionMessage?.action instanceof Api.MessageActionChatEditPhoto
        );
    }

    /**
     * True if the chat photo was deleted.
     */
    get photoDeleted(): boolean {
        return this._actionMessage?.action instanceof Api.MessageActionChatDeletePhoto;
    }

    /**
     * The new photo object (if available).
     */
    get photo(): Api.TypePhoto | undefined {
        return this._newPhoto;
    }

    /**
     * True if a message was pinned.
     */
    get newPin(): boolean {
        return this._pinned && this._pinnedIds.length > 0;
    }

    /**
     * True if a message was unpinned.
     */
    get unpin(): boolean {
        return !this._pinned && this._pinnedIds.length > 0;
    }

    /**
     * The IDs of pinned/unpinned messages.
     */
    get pinnedMessageIds(): number[] {
        return this._pinnedIds;
    }

    /**
     * The first pinned message ID.
     */
    get pinnedMessageId(): number | undefined {
        return this._pinnedIds.length > 0 ? this._pinnedIds[0] : undefined;
    }

    /**
     * Get the pinned message(s).
     */
    async getPinnedMessages(): Promise<Api.Message[] | undefined> {
        return fetchMessages(this, this._pinnedIds);
    }

    /**
     * Get the first pinned message.
     */
    async getPinnedMessage(): Promise<Api.Message | undefined> {
        const messages = await this.getPinnedMessages();
        return messages && messages.length > 0 ? messages[0] : undefined;
    }

    /**
     * Get the user(s) affected by this action.
     */
    async getUsers(): Promise<Api.User[] | undefined> {
        if (!this._client || this._userIds.length === 0) {
            return undefined;
        }
        try {
            const users: Api.User[] = [];
            for (const userId of this._userIds) {
                const entity = await this._client.getEntity(
                    new Api.PeerUser({ userId })
                );
                if (entity instanceof Api.User) {
                    users.push(entity);
                }
            }
            return users.length > 0 ? users : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Get the first affected user.
     */
    async getUser(): Promise<Api.User | undefined> {
        const users = await this.getUsers();
        return users && users.length > 0 ? users[0] : undefined;
    }

    /**
     * Respond to the action in the same chat.
     */
    async respond(params: {
        message?: string;
        parseMode?: any;
        file?: any;
        silent?: boolean;
    }): Promise<Api.Message | undefined> {
        if (!this._client || !this.chatId) return undefined;
        return this._client.sendMessage(this.chatId, params);
    }
}
