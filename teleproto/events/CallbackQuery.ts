import type { EntityLike } from "../define";
import { EventBuilder, EventCommonSender } from "./common";
import { Api } from "../tl";
import { returnBigInt, toSignedLittleBuffer } from "../Helpers";
import type { TelegramClient } from "../client/TelegramClient";
import { _getEntityPair, getInputPeer } from "../Utils";
import type { EditMessageParams, SendMessageParams } from "../client/methods/messages";

export interface NewCallbackQueryInterface {
    chats: EntityLike[];
    func?: { (event: CallbackQuery): boolean };
    fromUsers: EntityLike[];
    blacklistUsers: EntityLike[];
    pattern?: RegExp;
}

export const NewCallbackQueryDefaults: NewCallbackQueryInterface = {
    chats: [],
    fromUsers: [],
    blacklistUsers: [],
};

/**
 * Occurs whenever you sign in as a bot and a user
 * clicks one of the inline buttons on your messages.
 * Note that the `chats` parameter will **not** work with normal
 * IDs or peers if the clicked inline button comes from a "via bot"
 * message. The `chats` parameter also supports checking against the
 * `chatInstance` which should be used for inline callbacks.
 *
 * @example
 * ```ts
 * client.addEventHandler(async (event: CallbackQueryEvent) => {
 *     await event.answer({ message: `You chose ${event.patternMatch?.[1]}` });
 * }, new CallbackQuery({ pattern: /^choose:(.+)/ }));
 * ```
 */
export class CallbackQuery extends EventBuilder {
    match?: RegExp;

    private _noCheck: boolean;

    constructor(inlineQueryParams: Partial<NewCallbackQueryInterface> = {}) {
        const { chats, func, pattern } = inlineQueryParams;
        super({ chats, func, blacklistChats: false });

        this.match = pattern;

        this._noCheck = [this.chats, this.func, this.match].every(
            (i) => i === null || i === undefined
        );
    }

    build(
        update: Api.TypeUpdate | Api.TypeUpdates,
        callback: undefined,
        selfId = undefined
    ) {
        if (update instanceof Api.UpdateBotCallbackQuery) return new CallbackQueryEvent(update, update.peer, update.msgId);
        if (update instanceof Api.UpdateInlineBotCallbackQuery) {
            const packed = toSignedLittleBuffer(update.msgId.id, 8);
            const msgId = packed.readInt32LE(0);
            const peerId = packed.readInt32LE(4);
            const peer =
                peerId < 0
                    ? new Api.PeerChannel({ channelId: returnBigInt(-peerId) })
                    : new Api.PeerUser({ userId: returnBigInt(peerId) });
            return new CallbackQueryEvent(update, peer, msgId);
        }
    }

    filter(event: CallbackQueryEvent) {
        if (this._noCheck) return event;

        if (this.chats) {
            const { chatInstance, chatId } = event;
            const inside = this.chats.includes(chatInstance.toString()) || (!!chatId && this.chats.includes(chatId.toString()));
            if (inside === this.blacklistChats) return;
        }
        if (this.match) {
            const result = this.match.exec(new TextDecoder().decode(event.query.data));
            this.match.lastIndex = 0;
            if (!result) return;
            event.patternMatch = result;
        }
        return this.func ? this.func(event) : true;
    }
}

export interface AnswerCallbackQueryParams {
    message: string;
    cacheTime: number;
    url: string;
    alert: boolean;
}

export class CallbackQueryEvent extends EventCommonSender {
    /**
     * The original {@link Api.UpdateBotCallbackQuery} or {@link Api.UpdateInlineBotCallbackQuery} object.
     */
    query: Api.UpdateBotCallbackQuery | Api.UpdateInlineBotCallbackQuery;

    /**
     * The regex match object returned from successfully matching the
     * query `data` with the provided pattern in your event handler.
     */
    patternMatch: RegExpMatchArray | undefined;

    private _message: Api.Message | undefined;
    private _answered: boolean;

    constructor(
        query: Api.UpdateBotCallbackQuery | Api.UpdateInlineBotCallbackQuery,
        peer: Api.TypePeer,
        msgId: number
    ) {
        super({
            msgId,
            chatPeer: peer,
            broadcast: false,
        });
        this.query = query;
        this.patternMatch = undefined;
        this._senderId = returnBigInt(query.userId);
        this._message = undefined;
        this._answered = false;
    }

    _setClient(client: TelegramClient) {
        super._setClient(client);
        [this._sender, this._inputSender] = _getEntityPair(this._senderId!.toString(), this._entities, client._entityCache);
    }

    get id() {
        return this.query.queryId;
    }

    get messageId() {
        return this._messageId!;
    }

    get data() {
        return this.query.data;
    }

    get chatInstance() {
        return this.query.chatInstance;
    }

    async getMessage() {
        if (this._message) return this._message;
        const chat = this.isChannel ? await this.getInputChat() : undefined;
        [this._message] = await this._client!.getMessages(chat, { ids: this._messageId });
        return this._message;
    }

    async _refetchSender() {
        const senderId = this.senderId!.toString();
        this._sender = this._entities.get(senderId) ?? this._sender;
        if (!this._sender) return;
        this._inputSender = getInputPeer(this._chat);
        if ("accessHash" in this._inputSender) return;
        this._inputSender = this._client!._entityCache.getMarked(senderId);
        if (this._inputSender) return;
        const message = await this.getMessage();
        if (!message) return;
        this._sender = message._sender;
        this._inputSender = message._inputSender;
    }

    async answer({
        message,
        cacheTime,
        url,
        alert,
    }: Partial<AnswerCallbackQueryParams> = {}) {
        if (this._answered) return;
        const { queryId } = this.query;
        const request = new Api.messages.SetBotCallbackAnswer({ queryId, cacheTime: cacheTime ?? 0, alert, message, url });
        const result = await this._client!.invoke(request);
        this._answered = true;
        return result;
    }

    get viaInline() {
        return this.query instanceof Api.UpdateInlineBotCallbackQuery;
    }

    async respond(params: SendMessageParams = {}) {
        await this.answer();
        const inputChat = await this.getInputChat();
        await this._client!.sendMessage(inputChat!, params);
    }

    async reply(params: SendMessageParams = {}) {
        await this.answer();
        params.replyTo = this.messageId;
        const inputChat = await this.getInputChat();
        await this._client!.sendMessage(inputChat!, params);
    }

    async edit(params: EditMessageParams) {
        if (this.viaInline) throw new Error("Editing messages sent via inline mode is not supported yet");
        const inputChat = await this.getInputChat();
        const edited = await this._client!.editMessage(inputChat!, { ...params, message: params.message ?? this.messageId });
        await this.answer();
        return edited;
    }

    async delete({ revoke = true }: { revoke?: boolean } = {}) {
        if (this._client) {
            return this._client.deleteMessages(
                await this.getInputChat(),
                [this.messageId],
                { revoke }
            );
        }
    }
}
