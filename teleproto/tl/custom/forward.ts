import { ChatGetter } from "./chatGetter";
import { SenderGetter } from "./senderGetter";
import { Api } from "../api";
import type { TelegramClient } from "../../client/TelegramClient";
import type { Entity } from "../../define";
import { _EntityType, _entityType, returnBigInt } from "../../Helpers";
import { _getEntityPair } from "../../peers/inputPeers";
import { getPeerId } from "../../peers/peerIds";

export class Forward extends SenderGetter {
    private originalFwd: Api.MessageFwdHeader;

    constructor(client: TelegramClient, original: Api.MessageFwdHeader, entities: Map<string, Entity>) {
        super();
        this.originalFwd = original;
        const fromId = original.fromId ?? undefined;
        const isFromUser = !!fromId && _entityType(fromId) === _EntityType.USER;
        const markedId = fromId && getPeerId(fromId);
        const [entity, inputEntity] = markedId ? _getEntityPair(markedId, entities, client._entityCache) : [];
        if (isFromUser) {
            ChatGetter.initChatClass(this, {});
            SenderGetter.initSenderClass(this, { senderId: returnBigInt(markedId!), sender: entity, inputSender: inputEntity });
        } else {
            ChatGetter.initChatClass(this, { chatPeer: fromId, chat: entity, inputChat: inputEntity });
            SenderGetter.initSenderClass(this, {});
        }
        this._client = client;
    }
}

export interface Forward extends ChatGetter, SenderGetter {}
