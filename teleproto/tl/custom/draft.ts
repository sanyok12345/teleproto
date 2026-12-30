import type { Entity } from "../../define";
import type { TelegramClient } from "../../client/TelegramClient";
import { getInputPeer, getPeer } from "../../Utils";
import { Api } from "../api";

export class Draft {
    private _client: TelegramClient;
    private readonly _entity?: Entity;
    private readonly _peer: ReturnType<typeof getPeer>;
    private _inputEntity: Api.TypeInputPeer | undefined;
    private _text?: string;
    private _rawText?: string;
    private date?: Api.int;
    private linkPreview?: boolean;
    private replyToMsgId?: Api.int;

    constructor(
        client: TelegramClient,
        entity: Entity,
        draft: Api.TypeDraftMessage | undefined
    ) {
        this._client = client;
        this._peer = getPeer(entity);
        this._entity = entity;
        this._inputEntity = getInputPeer(entity);
        const { message, entities, noWebpage, date, replyTo } =
            draft instanceof Api.DraftMessage ? draft : new Api.DraftMessage({ message: "", date: -1 });
        this.linkPreview = !noWebpage;
        this._text = client.parseMode ? client.parseMode.unparse(message, entities || []) : message;
        this._rawText = message;
        this.date = date;
        if (replyTo && "replyToMsgId" in replyTo) this.replyToMsgId = replyTo.replyToMsgId;
    }

    get entity() {
        return this._entity;
    }

    get inputEntity() {
        this._inputEntity ??= this._client._entityCache.get(this._peer);
        return this._inputEntity;
    }
}
