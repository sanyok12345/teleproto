import { Api } from "../tl";
import type { Entity, EntityLike } from "../define";
import { chatPeerOf, EventBuilder, EventCommon, fetchMessages } from "./common";

export interface MessageReadInterface {
    /**
     * Filter by chats where messages were read.
     */
    chats?: EntityLike[];
    /**
     * Whether to treat the chats as a blacklist.
     */
    blacklistChats?: boolean;
    /**
     * `true` for the messages that you read, `false` for your messages that others read; both by default.
     */
    inbox?: boolean;
    /**
     * Custom filter function.
     */
    func?: CallableFunction;
}

type ReadUpdateType =
    | Api.UpdateReadHistoryInbox
    | Api.UpdateReadHistoryOutbox
    | Api.UpdateReadChannelInbox
    | Api.UpdateReadChannelOutbox
    | Api.UpdateReadMessagesContents
    | Api.UpdateChannelReadMessagesContents;

/**
 * Occurs whenever messages are marked as read.
 *
 * @example
 * ```ts
 * // When others read your messages
 * client.addEventHandler((event: MessageReadEvent) => {
 *     console.log(`My messages up to ${event.maxId} were read`);
 * }, new MessageRead({ inbox: false }));
 *
 * // When you read messages
 * client.addEventHandler((event: MessageReadEvent) => {
 *     console.log("I read messages");
 * }, new MessageRead({ inbox: true }));
 * ```
 */
export class MessageRead extends EventBuilder {
    private _inbox?: boolean;

    constructor(params: MessageReadInterface = {}) {
        super(params);
        this._inbox = params.inbox;
    }

    build(update: Api.TypeUpdate): MessageReadEvent | undefined {
        if (
            update instanceof Api.UpdateReadHistoryInbox ||
            update instanceof Api.UpdateReadHistoryOutbox ||
            update instanceof Api.UpdateReadChannelInbox ||
            update instanceof Api.UpdateReadChannelOutbox ||
            update instanceof Api.UpdateReadMessagesContents ||
            update instanceof Api.UpdateChannelReadMessagesContents
        ) {
            return new MessageReadEvent(update);
        }
        return undefined;
    }

    filter(event: MessageReadEvent): MessageReadEvent | undefined {
        if (this._inbox !== undefined && this._inbox !== event.inbox) return undefined;
        if (this.chats && event.chatId) {
            const inside = this.chats.includes(event.chatId.toString());
            if (inside === this.blacklistChats) return undefined;
        }
        if (this.func && !this.func(event)) return undefined;
        return event;
    }
}

/**
 * Represents a message read event.
 */
export class MessageReadEvent extends EventCommon {
    _eventName = "MessageRead";

    originalUpdate: ReadUpdateType & { _entities?: Map<string, Entity> };
    private _outbox: boolean;
    private _contents: boolean;
    private _maxId: number;
    private _messageIds: number[];

    constructor(update: ReadUpdateType) {
        super({ chatPeer: chatPeerOf(update) });
        const messageIds = "messages" in update ? update.messages : [];
        this.originalUpdate = update;
        this._outbox = update instanceof Api.UpdateReadHistoryOutbox || update instanceof Api.UpdateReadChannelOutbox;
        this._contents = "messages" in update;
        this._maxId = "maxId" in update ? update.maxId : Math.max(0, ...messageIds);
        this._messageIds = messageIds;
    }

    /**
     * Up to which message ID has been read.
     * Every message with ID <= maxId has been read.
     */
    get maxId(): number {
        return this._maxId;
    }

    /**
     * True if someone else read YOUR messages (outbox read).
     */
    get outbox(): boolean {
        return this._outbox;
    }

    /**
     * True if YOU read someone else's messages (inbox read).
     */
    get inbox(): boolean {
        return !this._outbox;
    }

    /**
     * True if this is a content read (e.g., voice message played).
     */
    get contents(): boolean {
        return this._contents;
    }

    /**
     * The IDs of messages whose contents were read.
     * Only set when `contents` is `true`.
     */
    get messageIds(): number[] {
        return this._messageIds;
    }

    /**
     * Whether any message IDs are available.
     */
    get isRead(): boolean {
        return this._maxId > 0 || this._messageIds.length > 0;
    }

    /**
     * Gets messages that were read (if message IDs are available).
     * Only works for content reads.
     */
    async getMessages(): Promise<Api.Message[] | undefined> {
        return fetchMessages(this, this._messageIds);
    }
}
