import { SenderGetter } from "./senderGetter";
import type { Entity, EntityLike } from "../../define";
import { Api } from "../api";
import type { TelegramClient } from "../../client/TelegramClient";
import type { EntityCache } from "../../entityCache";
import { ChatGetter } from "./chatGetter";
import { getReplyId, isPosted } from "../../messages/messageIds";
import { getInnerText } from "../../messages/messageText";
import { _getEntityPair } from "../../peers/inputPeers";
import { getMarkedId, getPeerId } from "../../peers/peerIds";
import { Forward } from "./forward";
import { File } from "./file";
import {
    EditMessageParams,
    ForwardMessagesParams,
    MarkAsReadParams,
    SendMessageParams,
    UpdatePinMessageParams,
} from "../../client/methods/messages";
import { DownloadMediaInterface } from "../../client/methods/downloads";
import * as rich from "../../richMessage";
import { returnBigInt } from "../../Helpers";
import { BigInteger } from "big-integer";
import { MessageButton } from "./messageButton";
import { Buffer } from "../../platform";

interface MessageBaseInterface {
    id: any;
    peerId?: any;
    date?: any;
    out?: any;
    mentioned?: any;
    mediaUnread?: any;
    silent?: any;
    post?: any;
    fromId?: any;
    replyTo?: any;
    message?: any;
    fwdFrom?: any;
    viaBotId?: any;
    media?: any;
    replyMarkup?: any;
    entities?: any;
    views?: any;
    editDate?: any;
    postAuthor?: any;
    groupedId?: any;
    fromScheduled?: any;
    legacy?: any;
    editHide?: any;
    pinned?: any;
    restrictionReason?: any;
    forwards?: any;
    ttlPeriod?: number;
    replies?: any;
    action?: any;
    reactions?: any;
    noforwards?: any;
    invertMedia?: any;
    effect?: any;
    _entities?: Map<string, Entity>;
}

function rememberStrangers({ id: messageId, peerId, fromId, _inputChat, _inputSender }: CustomMessage, cache: EntityCache): void {
    const channel = _inputChat instanceof Api.InputPeerChannel ? _inputChat : undefined;
    if (!_inputChat && peerId instanceof Api.PeerUser) cache.addSeen(peerId.userId, messageId);
    const isReadable = channel || !(peerId instanceof Api.PeerChannel);
    if (!_inputSender && fromId instanceof Api.PeerUser && isReadable) cache.addSeen(fromId.userId, messageId, channel);
}

function chatMessageId(message: CustomMessage): number {
    if (!isPosted(message)) {
        message._client?._log.warn(`Message ${message.id} is not in the chat yet, the request goes to the chat message with this ID`);
    }
    return message.id;
}

function toReaction(reaction: string | BigInteger | Api.TypeReaction): Api.TypeReaction {
    if (typeof reaction === "string") return new Api.ReactionEmoji({ emoticon: reaction });
    const isReady =
        reaction instanceof Api.ReactionEmoji ||
        reaction instanceof Api.ReactionCustomEmoji ||
        reaction instanceof Api.ReactionPaid ||
        reaction instanceof Api.ReactionEmpty;
    return isReady ? reaction : new Api.ReactionCustomEmoji({ documentId: returnBigInt(reaction) });
}

function peerIdsOf(action: Api.TypeMessageAction): string[] | undefined {
    if (action instanceof Api.MessageActionChatAddUser || action instanceof Api.MessageActionChatCreate) {
        return action.users.map((id) => id.toString());
    }
    if (action instanceof Api.MessageActionChatDeleteUser) return [action.userId.toString()];
    if (action instanceof Api.MessageActionChatJoinedByLink) return [action.inviterId.toString()];
    if (action instanceof Api.MessageActionChatMigrateTo) return [getPeerId(new Api.PeerChannel({ channelId: action.channelId }))];
    if (action instanceof Api.MessageActionChannelMigrateFrom) return [getPeerId(new Api.PeerChat({ chatId: action.chatId }))];
}

function rowsOf(markup?: Api.TypeReplyMarkup) {
    const isKeyboard = markup instanceof Api.ReplyInlineMarkup || markup instanceof Api.ReplyKeyboardMarkup;
    return isKeyboard ? markup.rows : undefined;
}

function switchInlineOf(markup?: Api.TypeReplyMarkup): Api.InlineButtonTypeSwitchInline | undefined {
    for (const { buttons } of rowsOf(markup) ?? []) {
        for (const { type } of buttons) {
            if (type instanceof Api.InlineButtonTypeSwitchInline) return type;
        }
    }
}

async function findMarkupBot(message: CustomMessage): Promise<EntityLike | undefined> {
    try {
        return message._neededMarkupBot();
    } catch {
        await message._reloadMessage();
    }
    try {
        return message._neededMarkupBot();
    } catch (error) {
        const bot = message.viaBotId ? await message.client!.getInputEntity(message.viaBotId) : await message.getInputSender();
        if (!bot) throw error;
        return bot;
    }
}

/** What {@link CustomMessage.click} chooses, and what it may share. */
export interface ButtonClickParam {
    /**
     * Index of the button or poll answer, starting from 0. Buttons are counted through all rows; with `j` this is the
     * index of the row. Pass a list to choose several answers of a poll.
     */
    i?: number | number[];
    /** Index of the button in row `i`. */
    j?: number;
    /**
     * Chooses the first button or poll answer with this text, or the first one for which this function returns a truthy
     * value. The function gets the text of the button, or the {@link Api.TextWithEntities} of the answer.
     */
    text?: string | Function;
    /** Chooses the first {@link MessageButton} or {@link Api.PollAnswer} for which this function returns a truthy value. */
    filter?: Function;
    /**
     * Sends this callback data without looking for a button; everything above is ignored then.
     * The request fails with `DATA_INVALID` if the message has no such button.
     */
    data?: Buffer;
    /**
     * Needed for a button that asks for your phone number, so that you never share it by accident: `true` for your own
     * number, a string for another one, or a contact with all details. The click fails without it.
     */
    sharePhone?: boolean | string | Api.InputMediaContact;
    /**
     * Needed for a button that asks for your location: `[longitude, latitude]`, or an {@link Api.InputMediaGeoPoint}
     * that cannot be taken the wrong way round. The click fails without it.
     */
    shareGeo?: [number, number] | Api.InputMediaGeoPoint;
    /**
     * Your 2FA password. Some buttons need it, like the one of BotFather that transfers a bot; the request fails with
     * `PASSWORD_HASH_INVALID` without it.
     */
    password?: string;
}

function chosenButton({ _buttons: rows = [], _buttonsFlat: buttons = [] }: CustomMessage, { i, j, text, filter }: ButtonClickParam) {
    if (typeof text === "function") return buttons.find((button) => text(button.text));
    if (text != undefined) return buttons.find((button) => button.text == text);
    if (filter != undefined) return buttons.find((button) => filter(button));
    const index = (Array.isArray(i) ? i[0] : i) ?? 0;
    return j == undefined ? buttons[index] : rows[index][j];
}

function chosenOptions(answers: Api.PollAnswer[], { i, text, filter }: ButtonClickParam): Buffer[] {
    if (Array.isArray(i)) return i.map((index) => answers[index].option);
    if (i != undefined) return [answers[i].option];
    const chosen = answers.find((answer) => {
        if (typeof text === "function") return text(answer.text);
        if (text != undefined) return answer.text.text == text;
        return filter?.(answer);
    });
    return chosen ? [chosen.option] : [];
}

export interface CustomMessage {
    /** @hidden */
    getBytes(): Buffer;
}

/**
 * The members that {@link Api.Message} and {@link Api.MessageService} share.
 *
 * It is also a {@link ChatGetter} and a {@link SenderGetter}, so you have access to all their properties and methods.
 */
export class CustomMessage extends SenderGetter {
    static CONSTRUCTOR_ID: number;
    static SUBCLASS_OF_ID: number;
    CONSTRUCTOR_ID!: number;
    SUBCLASS_OF_ID!: number;

    /**
     * Whether the message is outgoing (i.e. you sent it from
     * another session) or incoming (i.e. someone else sent it).
     *
     * Note that messages in your own chat are always incoming,
     * but this member will be `true` if you send a message
     * to your own chat. Messages you forward to your chat are
     * **not** considered outgoing, just like official clients
     * display them.
     */
    out?: boolean;
    /**
     * Whether you were mentioned in this message or not.
     * Note that replies to your own messages also count as mentions.
     */
    mentioned?: boolean;
    /** Whether you have read the media in this message
     * or not, e.g. listened to the voice note media.
     */
    mediaUnread?: boolean;
    /**
     * Whether people are notified of this message without a sound,
     * see {@link https://telegram.org/blog/silent-messages-slow-mode|silent messages}.
     */
    silent?: boolean;
    /**
     * Whether this message is a post in a broadcast
     * channel or not.
     */
    post?: boolean;
    /**
     * Whether this message was originated from a previously-scheduled
     * message or not.
     */
    fromScheduled?: boolean;
    /**
     * Whether this is a legacy message or not.
     */
    legacy?: boolean;
    /**
     * Whether apps should hide that this message was edited.
     */
    editHide?: boolean;
    /**
     *  Whether this message is currently pinned or not.
     */
    pinned?: boolean;
    /**
     * The ID of this message. This field is *always* present.
     * Any other member is optional and may be `undefined`.
     */
    id!: number;
    /**
     * The peer who sent this message, which is either
     * {@link Api.PeerUser}, {@link Api.PeerChat} or {@link Api.PeerChannel}.
     * It is not set for anonymous messages.
     */
    fromId?: Api.TypePeer;
    /**
     * The peer to which this message was sent, which is either
     * {@link Api.PeerUser}, {@link Api.PeerChat} or {@link Api.PeerChannel}.
     * This will always be present except for empty messages.
     */
    peerId!: Api.TypePeer;
    /**
     * The original forward header if this message is a forward.
     * You should probably use the `forward` property instead.
     */
    fwdFrom?: Api.TypeMessageFwdHeader;
    /**
     * The ID of the bot used to send this message
     * through its inline mode (e.g. "via @like").
     */
    viaBotId?: bigInt.BigInteger;
    /**
     * The original reply header if this message is replying to another.
     */
    replyTo?: Api.MessageReplyHeader;
    /**
     * The timestamp indicating when this message was sent.
     * This will always be present except for empty messages.
     */
    date!: number;
    /**
     * The string text of the message for {@link Api.Message} instances,
     * which will be `undefined` for other types of messages.
     */
    message!: string;
    /**
     * The media sent with this message if any (such as photos, videos, documents, gifs, stickers, etc.).
     *
     * You may want to access the `photo`, `document` etc. properties instead.
     */
    media?: Api.TypeMessageMedia;
    /**
     * The reply markup for this message (which was sent either via a bot or by a bot).
     * You probably want to access `buttons` instead.
     */
    replyMarkup?: Api.TypeReplyMarkup;
    /**
     * The list of markup entities in this message,
     * such as bold, italics, code, hyperlinks, etc.
     */
    entities?: Api.TypeMessageEntity[];
    /**
     *  The number of views this message from a broadcast channel has.
     *  This is also present in forwards.
     */
    views?: number;
    /**
     * The number of times this message has been forwarded.
     */
    forwards?: number;
    /**
     * How many replies this message has, and details about the comments of a post.
     */
    replies?: Api.TypeMessageReplies;
    /**
     * The date when this message was last edited.
     */
    editDate?: number;
    /**
     * The display name of the message sender to show in messages sent to broadcast channels.
     */
    postAuthor?: string;
    /**
     *  If this message belongs to a group of messages (photo albums or video albums),
     *  all of them will have the same value here.
     */
    groupedId?: BigInteger;
    /**
     * The reasons why this message was restricted, if it was.
     */
    restrictionReason?: Api.TypeRestrictionReason[];
    /**
     * The message action object of the message for {@link Api.MessageService}
     * instances, which will be `undefined` for other types of messages.
     */
    action!: Api.TypeMessageAction;
    /**
     * The Time To Live period configured for this message.
     * The message should be erased from wherever it's stored (memory, a
     * local database, etc.) when this threshold is met.
     */
    ttlPeriod?: number;
    reactions?: Api.MessageReactions;
    noforwards?: boolean;
    invertMedia?: boolean;
    effect?: BigInteger;
    quickReplyShortcutId?: number;
    scheduleRepeatPeriod?: number;
    offline?: boolean;
    videoProcessingPending?: boolean;
    reactionsArePossible?: boolean;
    fromRank?: string;
    fromBoostsApplied?: number;
    savedPeerId?: Api.TypePeer;
    viaBusinessBotId?: BigInteger;
    guestchatViaFrom?: Api.TypePeer;
    factcheck?: Api.TypeFactCheck;
    suggestedPost?: Api.TypeSuggestedPost;
    paidSuggestedPostStars?: boolean;
    paidSuggestedPostTon?: boolean;
    paidMessageStars?: BigInteger;
    reportDeliveryUntilDate?: number;
    summaryFromLanguage?: string;
    transcribed?: boolean;
    transcriptionTimestamps?: Api.TypeTranscriptionTimestamp[];
    /**
     * Rich message content: a PageBlock tree with tables,
     * headings, lists and inline media. When its `part` flag is set, the
     * delivery was truncated — use {@link fetchRichMessage} to load the rest.
     */
    richMessage?: Api.TypeRichMessage;
    /** @hidden */
    _scheduled?: boolean;
    /** @hidden */
    _actionEntities?: any;
    /** @hidden */
    _client?: TelegramClient;
    /** @hidden */
    _text?: string;
    /** @hidden */
    _file?: File;
    /** @hidden */
    _replyMessage?: Api.Message;
    /** @hidden */
    _buttons?: MessageButton[][];
    /** @hidden */
    _buttonsFlat?: MessageButton[];
    /** @hidden */
    _buttonsCount?: number;
    /** @hidden */
    _viaBot?: EntityLike;
    /** @hidden */
    _viaInputBot?: EntityLike;
    /** @hidden */
    _inputSender?: any;
    /** @hidden */
    _forward?: Forward;
    /** @hidden */
    _sender?: any;
    /** @hidden */
    _entities?: Map<string, Entity>;

    originalArgs: any;

    /** @hidden */
    static readonly READ_FIELDS: readonly string[] = [
        "out", "mentioned", "mediaUnread", "silent", "post", "fromScheduled", "legacy", "editHide", "ttlPeriod", "id", "fromId", "peerId",
        "fwdFrom", "viaBotId", "replyTo", "date", "message", "media", "replyMarkup", "entities", "views", "forwards", "replies", "editDate",
        "pinned", "postAuthor", "groupedId", "restrictionReason", "action", "noforwards", "reactions",
    ];

    patternMatch?: RegExpMatchArray;

    init({
        id, peerId, date, out, mentioned, mediaUnread, silent, post, fromId, replyTo, message, fwdFrom, viaBotId, media, replyMarkup,
        entities, views, editDate, postAuthor, groupedId, fromScheduled, legacy, editHide, pinned, restrictionReason, forwards, replies,
        action, reactions, noforwards, ttlPeriod, _entities,
    }: MessageBaseInterface) {
        if (!id) throw new Error("id is a required attribute for Message");
        this.out = out;
        this.mentioned = mentioned;
        this.mediaUnread = mediaUnread;
        this.silent = silent;
        this.post = post;
        this.fromScheduled = fromScheduled;
        this.legacy = legacy;
        this.editHide = editHide;
        this.ttlPeriod = ttlPeriod;
        this.id = id;
        this.fromId = fromId;
        this.peerId = peerId;
        this.fwdFrom = fwdFrom;
        this.viaBotId = viaBotId;
        this.replyTo = replyTo;
        this.date = date;
        this.message = message;
        this.media = media instanceof Api.MessageMediaEmpty ? media : undefined;
        this.replyMarkup = replyMarkup;
        this.entities = entities;
        this.views = views;
        this.forwards = forwards;
        this.replies = replies;
        this.editDate = editDate;
        this.pinned = pinned;
        this.postAuthor = postAuthor;
        this.groupedId = groupedId;
        this.restrictionReason = restrictionReason;
        this.action = action;
        this.noforwards = noforwards;
        this.reactions = reactions;
        this._completeRead(_entities);
    }

    /** @hidden */
    _completeRead(entities = new Map<string, Entity>()) {
        const { id, fromId, peerId, post, out } = this;
        if (!id) throw new Error("id is a required attribute for Message");
        const sender = fromId || (post || (!out && peerId instanceof Api.PeerUser) ? peerId : undefined);
        this._entities = entities;
        this._client = undefined;
        this._text = undefined;
        this._file = undefined;
        this._replyMessage = undefined;
        this._buttons = undefined;
        this._buttonsFlat = undefined;
        this._buttonsCount = 0;
        this._viaBot = undefined;
        this._viaInputBot = undefined;
        this._actionEntities = undefined;

        ChatGetter.initChatClass(this, { chatPeer: peerId, broadcast: post });
        SenderGetter.initSenderClass(this, {
            senderId: sender ? getMarkedId(sender) : undefined,
        });

        this._forward = undefined;
    }

    constructor(args: MessageBaseInterface) {
        super();
        this.init(args);
    }

    _finishInit(client: TelegramClient, entities: Map<string, Entity>, inputChat?: EntityLike) {
        const cache = client._entityCache;
        this._client = client;
        const { senderId, chatId, viaBotId, fwdFrom, action } = this;
        if (senderId) [this._sender, this._inputSender] = _getEntityPair(senderId.toString(), entities, cache);
        if (chatId) [this._chat, this._inputChat] = _getEntityPair(chatId.toString(), entities, cache);
        if (inputChat) this._inputChat = inputChat;
        if (!client._bot && isPosted(this)) rememberStrangers(this, cache);
        if (viaBotId) [this._viaBot, this._viaInputBot] = _getEntityPair(viaBotId.toString(), entities, cache);
        if (fwdFrom) this._forward = new Forward(client, fwdFrom, entities);
        const peerIds = action && peerIdsOf(action);
        if (peerIds) this._actionEntities = peerIds.map((id) => entities.get(id));
    }

    get client() {
        return this._client;
    }

    get text() {
        if (this._text === undefined && this._client) {
            const { parseMode } = this._client;
            this._text = parseMode ? parseMode.unparse(this.message || "", this.entities || []) : this.message;
        }
        return this._text || "";
    }

    set text(value: string) {
        this._text = value;
        const parseMode = this._client?.parseMode;
        [this.message, this.entities] = parseMode ? parseMode.parse(value) : [value, []];
    }

    get rawText() {
        return this.message || "";
    }

    set rawText(value: string) {
        this.message = value;
        this.entities = [];
        this._text = "";
    }

    get isReply(): boolean {
        return !!this.replyTo;
    }

    get isScheduled(): boolean {
        return this._scheduled === true;
    }

    set isScheduled(value: boolean) {
        this._scheduled = value;
    }

    get forward() {
        return this._forward;
    }

    async _refetchSender() {
        await this._reloadMessage();
    }

    /** @hidden */
    async _reloadMessage() {
        const client = this._client;
        if (!client || !isPosted(this)) return;
        let fresh: CustomMessage | undefined;
        try {
            const chat = this.isChannel ? await this.getInputChat() : undefined;
            [fresh] = await client.getMessages(chat, { ids: this.id });
        } catch (e) {
            client._log.error("Got error while trying to finish init message with id " + this.id, e);
            if (client._errorHandler) await client._errorHandler(e as Error);
        }
        if (!fresh) return;
        this._sender = fresh._sender;
        this._inputSender = fresh._inputSender;
        this._chat = fresh._chat;
        this._inputChat = fresh._inputChat;
        this._viaBot = fresh._viaBot;
        this._viaInputBot = fresh._viaInputBot;
        this._forward = fresh._forward;
        this._actionEntities = fresh._actionEntities;
    }

    /**
     * The buttons of this message, row by row. `undefined` if it has none, or if the library first has to ask for the
     * chat or the bot: {@link getButtons} does that.
     */
    get buttons() {
        if (!this._buttons && this.replyMarkup && this.inputChat) {
            try {
                this._setButtons(this.inputChat, this._neededMarkupBot());
            } catch {}
        }
        return this._buttons;
    }

    /** Same as {@link buttons}, but asks for the chat and the bot if they are not known yet. */
    async getButtons() {
        if (!this.buttons && this.replyMarkup) {
            const chat = await this.getInputChat();
            if (!chat) return;
            this._setButtons(chat, await findMarkupBot(this));
        }
        return this._buttons;
    }

    get buttonCount() {
        this._buttonsCount ||= rowsOf(this.replyMarkup)?.reduce((count, { buttons }) => count + buttons.length, 0) ?? 0;
        return this._buttonsCount;
    }

    get file() {
        if (!this._file) {
            const media = this.photo || this.document;
            if (media) {
                this._file = new File(media);
            }
        }
        return this._file;
    }

    get photo() {
        const { media, action } = this;
        if (media instanceof Api.MessageMediaPhoto) return media.photo instanceof Api.Photo ? media.photo : undefined;
        if (action instanceof Api.MessageActionChatEditPhoto) return action.photo;
        const web = this.webPreview;
        return web && web.photo instanceof Api.Photo ? web.photo : undefined;
    }

    get document() {
        const { media } = this;
        if (media instanceof Api.MessageMediaDocument) return media.document instanceof Api.Document ? media.document : undefined;
        const web = this.webPreview;
        return web && web.document instanceof Api.Document ? web.document : undefined;
    }

    get webPreview() {
        const { media } = this;
        if (media instanceof Api.MessageMediaWebPage && media.webpage instanceof Api.WebPage) return media.webpage;
    }

    get audio() {
        return this._documentByAttribute(
            Api.DocumentAttributeAudio,
            (attr: Api.DocumentAttributeAudio) => !attr.voice
        );
    }

    get voice() {
        return this._documentByAttribute(
            Api.DocumentAttributeAudio,
            (attr: Api.DocumentAttributeAudio) => !!attr.voice
        );
    }

    get video() {
        return this._documentByAttribute(Api.DocumentAttributeVideo);
    }

    get videoNote() {
        return this._documentByAttribute(
            Api.DocumentAttributeVideo,
            (attr: Api.DocumentAttributeVideo) => !!attr.roundMessage
        );
    }

    get gif() {
        return this._documentByAttribute(Api.DocumentAttributeAnimated);
    }

    get sticker() {
        return this._documentByAttribute(Api.DocumentAttributeSticker);
    }

    get contact() {
        if (this.media instanceof Api.MessageMediaContact) {
            return this.media;
        }
    }

    get game() {
        if (this.media instanceof Api.MessageMediaGame) {
            return this.media.game;
        }
    }

    get geo() {
        if (
            this.media instanceof Api.MessageMediaGeo ||
            this.media instanceof Api.MessageMediaGeoLive ||
            this.media instanceof Api.MessageMediaVenue
        ) {
            return this.media.geo;
        }
    }

    get invoice() {
        if (this.media instanceof Api.MessageMediaInvoice) {
            return this.media;
        }
    }

    get poll() {
        if (this.media instanceof Api.MessageMediaPoll) {
            return this.media;
        }
    }

    get venue() {
        if (this.media instanceof Api.MessageMediaVenue) {
            return this.media;
        }
    }

    get dice() {
        if (this.media instanceof Api.MessageMediaDice) {
            return this.media;
        }
    }

    get actionEntities() {
        return this._actionEntities;
    }

    get viaBot() {
        return this._viaBot;
    }

    get viaInputBot() {
        return this._viaInputBot;
    }

    get replyToMsgId() {
        return this.replyTo?.replyToMsgId;
    }

    get toId() {
        if (this._client && !this.out && this.isPrivate) {
            return new Api.PeerUser({
                userId: this._client._selfInputPeer?.userId!,
            });
        }
        return this.peerId;
    }

    /** Plain-text rendering of {@link richMessage}, or `undefined` if the message is not rich. */
    get richText(): string | undefined {
        return this.richMessage instanceof Api.RichMessage
            ? rich.toPlainText(this.richMessage)
            : undefined;
    }

    /** Buttons contained in {@link richMessage} (inline text buttons and block-level page buttons), in document order. */
    get richButtons(): rich.RichButton[] {
        return this.richMessage && this.richMessage instanceof Api.RichMessage
            ? rich.collectButtons(this.richMessage)
            : [];
    }

    /** Markdown rendering of {@link richMessage}, or `undefined` if the message is not rich. */
    get richMarkdown(): string | undefined {
        return this.richMessage instanceof Api.RichMessage
            ? rich.toMarkdown(this.richMessage)
            : undefined;
    }

    /** HTML rendering of {@link richMessage}, or `undefined` if the message is not rich. */
    get richHtml(): string | undefined {
        return this.richMessage instanceof Api.RichMessage
            ? rich.toHtml(this.richMessage)
            : undefined;
    }

    /**
     * Ensures the full rich message content is available. When the server
     * truncated the delivery (`richMessage.part`), fetches the rest via
     * `messages.getRichMessage` and updates this message in place.
     *
     * @returns This message with complete `richMessage` content.
     */
    async fetchRichMessage(): Promise<Api.Message> {
        const current = this.richMessage;
        if (!this._client || !(current instanceof Api.RichMessage) || !current.part) return this as unknown as Api.Message;
        const full = await this._client.getRichMessage(
            (await this.getInputChat())!,
            this.id
        );
        if (full?.richMessage) this.richMessage = full.richMessage;
        return this as unknown as Api.Message;
    }

    getEntitiesText(cls?: Function): any {
        if (!this.entities?.length) return;
        const entities = cls ? this.entities.filter((entity) => entity instanceof cls) : this.entities;
        const texts = getInnerText(this.message || "", entities);
        return entities.map((entity, index) => [entity, texts[index]]);
    }

    /**
     * Fetches the message this one replies to. It is asked for through the reply, because bots cannot get the messages of
     * other bots by ID; the ID is used if that finds nothing, for example because this message was deleted.
     */
    async getReplyMessage(): Promise<Api.Message | undefined> {
        const client = this._client;
        if (this._replyMessage || !client) return this._replyMessage;
        if (!this.replyTo) return undefined;
        if (isPosted(this)) {
            const chat = this.isChannel ? await this.getInputChat() : undefined;
            [this._replyMessage] = await client.getMessages(chat, { ids: new Api.InputMessageReplyTo({ id: this.id }) });
        }
        const { replyToMsgId, replyToPeerId } = this.replyTo;
        const isInThisChat = !replyToPeerId || getPeerId(replyToPeerId) === this.chatId?.toString();
        if (!this._replyMessage && replyToMsgId && isInThisChat) {
            [this._replyMessage] = await client.getMessages(this.isChannel ? this._inputChat : undefined, { ids: replyToMsgId });
        }
        return this._replyMessage;
    }

    async respond(params: SendMessageParams) {
        if (this._client) {
            return this._client.sendMessage(
                (await this.getInputChat())!,
                params
            );
        }
    }

    async reply(params: SendMessageParams) {
        if (this._client) {
            const replyTo = getReplyId(this as unknown as Api.Message, params.quickReplyShortcut);
            return this._client.sendMessage(
                (await this.getInputChat())!,
                { ...params, replyTo }
            );
        }
    }

    async forwardTo(
        entity: EntityLike,
        params?: Omit<ForwardMessagesParams, "messages" | "fromPeer">
    ) {
        if (this._client) {
            entity = await this._client.getInputEntity(entity);
            return this._client.forwardMessages(entity, {
                ...params,
                messages: [chatMessageId(this)],
                fromPeer: (await this.getInputChat())!,
            });
        }
    }

    async edit(params: Omit<EditMessageParams, "message">) {
        const param = { ...params } as EditMessageParams;
        if (this.fwdFrom || !this._client) return undefined;
        param.linkPreview ??= !!this.webPreview;
        param.buttons ??= this.replyMarkup;
        param.message = this.id;
        if (this.isScheduled) {
            param.schedule ??= this.date;
            param.scheduleRepeatPeriod ??= this.scheduleRepeatPeriod;
        }
        param.quickReplyShortcutId ??= this.quickReplyShortcutId;
        return this._client.editMessage((await this.getInputChat())!, param);
    }

    async delete({ revoke = true }: { revoke?: boolean } = {}) {
        if (this._client) {
            return this._client.deleteMessages(
                await this.getInputChat(),
                [isPosted(this) ? this.id : (this as unknown as Api.Message)],
                {
                    revoke,
                }
            );
        }
    }

    async pin(params?: UpdatePinMessageParams) {
        if (this._client) {
            const entity = await this.getInputChat();
            if (entity === undefined) {
                throw Error(
                    "Failed to pin message due to cannot get input chat."
                );
            }
            return this._client.pinMessage(entity, chatMessageId(this), params);
        }
    }

    async unpin(params?: UpdatePinMessageParams) {
        if (this._client) {
            const entity = await this.getInputChat();
            if (entity === undefined) {
                throw Error(
                    "Failed to unpin message due to cannot get input chat."
                );
            }
            return this._client.unpinMessage(entity, chatMessageId(this), params);
        }
    }

    async downloadMedia(params?: DownloadMediaInterface): Promise<string | Buffer | undefined> {
        if (this._client) return this._client.downloadMedia(this as unknown as Api.Message, params || {});
    }

    async markAsRead(params?: MarkAsReadParams) {
        if (this._client) {
            const entity = await this.getInputChat();
            if (entity === undefined) {
                throw Error(
                    `Failed to mark message id ${this.id} as read due to cannot get input chat.`
                );
            }
            return this._client.markAsRead(entity, this.id, params);
        }
    }

    async react(
        reaction?:
            | string
            | BigInteger
            | Api.TypeReaction
            | (string | BigInteger | Api.TypeReaction)[],
        big?: boolean,
        addToRecent?: boolean
    ) {
        if (!this._client) return;

        const given = Array.isArray(reaction) ? reaction : reaction == undefined ? [] : [reaction];
        const reactions = given.map(toReaction);
        return this._client.sendReaction((await this.getInputChat())!, chatMessageId(this), reactions, big, addToRecent);
    }

    async getReactions(
        limit?: number,
        reaction?: string | Api.TypeReaction,
        offset?: string
    ) {
        if (!this._client) return;
        return this._client.getReactionUsers(
            (await this.getInputChat())!,
            this.id,
            { limit, reaction, offset }
        );
    }

    async copy(
        entity: EntityLike,
        params?: Omit<
            ForwardMessagesParams,
            "messages" | "fromPeer" | "dropAuthor"
        >
    ) {
        if (!this._client) return;
        entity = await this._client.getInputEntity(entity);
        const sent = await this._client.forwardMessages(entity, {
            ...params,
            messages: [chatMessageId(this)],
            fromPeer: (await this.getInputChat())!,
            dropAuthor: true,
        });
        return sent[0];
    }

    /**
     * Clicks a button of this message, see `MessageButton.click`, or votes in its poll.
     *
     * Does nothing if the message has neither, or if no button matches. In a poll, a choice that matches no answer takes
     * your vote back.
     * @example
     * ```ts
     * // The first button
     * await message.click({ i: 0 });
     *
     * // The first button of the second row
     * await message.click({ i: 1, j: 0 });
     *
     * // By text, or by callback data
     * await message.click({ text: "👍" });
     * await message.click({ data: Buffer.from("payload") });
     *
     * // A button that asks for your phone number
     * await message.click({ i: 0, sharePhone: true });
     * ```
     */
    async click({
        i,
        j,
        text,
        filter,
        data,
        sharePhone,
        shareGeo,
        password,
    }: ButtonClickParam) {
        const { client } = this;
        if (!client) return;
        if (data) {
            const chat = await this.getInputChat();
            if (!chat) return;
            const button = new Api.KeyboardInlineButton({ text: "", type: new Api.InlineButtonTypeCallback({ data }) });
            return new MessageButton(client, button, chat, undefined, chatMessageId(this)).click({ sharePhone, shareGeo, password });
        }
        if (this.poll) {
            const options = chosenOptions(this.poll.poll.answers as Api.PollAnswer[], { i, text, filter });
            const chat = await this.getInputChat();
            if (!chat) return;
            return client.invoke(new Api.messages.SendVote({ peer: chat, msgId: chatMessageId(this), options }));
        }
        if (!(await this.getButtons())) return;
        return chosenButton(this, { i, j, text, filter })?.click({ sharePhone, shareGeo, password });
    }

    /** @hidden */
    _setButtons(chat: EntityLike, bot?: EntityLike) {
        const { client, id } = this;
        const rows = rowsOf(this.replyMarkup);
        if (!client || !rows) return;
        this._buttons = rows.map(({ buttons }) => buttons.map((button) => new MessageButton(client, button, chat, bot, id)));
        this._buttonsFlat = this._buttons.flat();
    }

    /** @hidden */
    _neededMarkupBot() {
        if (!this.client) return;
        const switchInline = switchInlineOf(this.replyMarkup);
        if (!switchInline) return;
        const bot = switchInline.samePeer || !this.viaBotId
            ? this._inputSender
            : this.client._entityCache.getMarked(this.viaBotId.toString());
        if (!bot) throw new Error("No input sender");
        return bot;
    }

    /** @hidden */
    _documentByAttribute(kind: Function, condition?: Function) {
        const { document } = this;
        const attribute = document?.attributes.find((candidate) => candidate instanceof kind);
        return attribute && (!condition || condition(attribute)) ? document : undefined;
    }
}
