import type { Entity, EntityLike } from "../../define";
import type { TelegramClient } from "../../client/TelegramClient";
import { getMarkedId, getPeerId } from "../../peers/peerIds";
import { Api } from "../api";
import type bigInt from "big-integer";

const MAX_SEARCHED_DIALOGS = 100;

export interface ChatGetterConstructorParams {
    chatPeer?: EntityLike;
    inputChat?: EntityLike;
    chat?: EntityLike;
    broadcast?: boolean;
}

async function findDialog(client: TelegramClient, chatId: bigInt.BigInteger) {
    for await (const dialog of client.iterDialogs({ limit: MAX_SEARCHED_DIALOGS })) {
        if (dialog.id!.eq(chatId)) return dialog;
    }
}

export class ChatGetter {
    _chatPeer?: EntityLike;
    _inputChat?: EntityLike;
    _chat?: Entity;
    _broadcast?: boolean;
    public _client?: TelegramClient;

    static initChatClass(
        c: any,
        { chatPeer, inputChat, chat, broadcast }: ChatGetterConstructorParams
    ) {
        c._chatPeer = chatPeer;
        c._inputChat = inputChat;
        c._chat = chat;
        c._broadcast = broadcast;
        c._client = undefined;
    }

    get chat() {
        return this._chat;
    }

    async getChat() {
        const isKnown = this._chat && !("min" in this._chat && this._chat.min);
        if (isKnown) return this._chat;
        try {
            await this.getInputChat();
            if (this._inputChat) this._chat = await this._client?.getEntity(this._inputChat);
        } catch {
            await this._refetchChat();
        }
        return this._chat;
    }

    get inputChat() {
        if (!this._inputChat && this._chatPeer && this._client) {
            try {
                this._inputChat = this._client._entityCache.getMarked(getPeerId(this._chatPeer));
            } catch {}
        }
        return this._inputChat;
    }

    async getInputChat() {
        if (!this.inputChat && this._chatPeer && this._client) {
            try {
                this._inputChat = await this._client.getInputEntity(this._chatPeer);
                return this._inputChat;
            } catch {}
        }
        if (!this._inputChat && this.chatId && this._client) {
            try {
                const dialog = await findDialog(this._client, this.chatId);
                if (dialog) {
                    this._chat = dialog.entity;
                    this._inputChat = dialog.inputEntity;
                }
            } catch {}
        }
        return this._inputChat;
    }

    get chatId() {
        return this._chatPeer ? getMarkedId(this._chatPeer) : undefined;
    }

    get isPrivate() {
        return this._chatPeer ? this._chatPeer instanceof Api.PeerUser : undefined;
    }

    get isGroup() {
        if (!this._broadcast && this.chat && "broadcast" in this.chat) {
            this._broadcast = Boolean(this.chat.broadcast);
        }
        if (this._chatPeer instanceof Api.PeerChannel) return this._broadcast === undefined ? undefined : !this._broadcast;
        return this._chatPeer instanceof Api.PeerChat;
    }

    get isChannel() {
        return this._chatPeer instanceof Api.PeerChannel;
    }

    async _refetchChat() {}
}
