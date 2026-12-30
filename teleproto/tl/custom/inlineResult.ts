import type { TelegramClient } from "../../client/TelegramClient";
import type { EntityLike, MessageIDLike } from "../../define";
import { Api } from "../api";
import { getReplyId } from "../../Utils";

export class InlineResult {
    private readonly _entity: EntityLike | undefined;
    private readonly _queryId: Api.long | undefined;
    private readonly result: Api.TypeBotInlineResult;
    private _client: TelegramClient;

    constructor(
        client: TelegramClient,
        original: Api.TypeBotInlineResult,
        queryId?: Api.long,
        entity?: EntityLike
    ) {
        this._client = client;
        this.result = original;
        this._queryId = queryId;
        this._entity = entity;
    }

    get type() {
        return this.result.type;
    }

    get message() {
        return this.result.sendMessage;
    }

    get description() {
        return this.result.description;
    }

    get url() {
        if (this.result instanceof Api.BotInlineResult) {
            return this.result.url;
        }
    }

    get photo() {
        return this.result instanceof Api.BotInlineResult ? this.result.thumb : this.result.photo;
    }

    get document() {
        return this.result instanceof Api.BotInlineResult ? this.result.content : this.result.document;
    }

    async click(
        entity?: EntityLike,
        replyTo?: MessageIDLike,
        silent: boolean = false,
        clearDraft: boolean = false,
        hideVia: boolean = false
    ) {
        const peer = entity ? await this._client.getInputEntity(entity) : this._entity;
        if (!peer) throw new Error("You must provide the entity where the result should be sent to");
        const replyToMsgId = getReplyId(replyTo);
        return this._client.invoke(
            new Api.messages.SendInlineBotResult({
                peer,
                queryId: this._queryId,
                id: this.result.id,
                silent,
                clearDraft,
                hideVia,
                replyTo: replyToMsgId == undefined ? undefined : new Api.InputReplyToMessage({ replyToMsgId }),
            })
        );
    }
}
