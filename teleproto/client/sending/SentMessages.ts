import type { EntityLike } from "../../define";
import { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import { isMessage } from "../../messages/messageIds";
import { collectEntities } from "../../peers/entityMap";
import { isOfChat } from "./chatPeer";

export type SendRequest =
    | Api.messages.SendMessage
    | Api.messages.SendMedia
    | Api.messages.SendMultiMedia
    | Api.messages.ForwardMessages;

interface Answer {
    update?: Api.TypeUpdate;
    updates?: Api.TypeUpdate[];
    otherUpdates?: Api.TypeUpdate[];
    messages?: Api.TypeMessage[];
    newMessages?: Api.TypeMessage[];
    users?: Api.TypeUser[];
    chats?: Api.TypeChat[];
}

function randomIdsOf({ multiMedia, randomId }: any): string[] {
    return (multiMedia ? multiMedia.map((media: Api.InputSingleMedia) => media.randomId) : [randomId].flat()).map(String);
}

export class SentMessages {
    private readonly randomIds: string[];
    private readonly chat: EntityLike;
    private readonly named = new Map<string, number>();
    private readonly messages = new Map<number, Api.Message>();
    private readonly gone = new Set<number>();

    constructor(
        private readonly client: TelegramClient,
        request: any,
        chat: EntityLike,
        private readonly fromAnyChat = false
    ) {
        this.randomIds = randomIdsOf(request);
        this.chat = request.quickReplyShortcut ? new Api.InputPeerSelf() : chat;
    }

    read(answer: object, isReply = false): this {
        const { update, updates, otherUpdates, messages, newMessages, users = [], chats = [] } = answer as Answer;
        const entities = collectEntities(users, chats);
        const take = (message: Api.TypeMessage) => {
            const isEmpty = message instanceof Api.MessageEmpty;
            if (!isEmpty && !isMessage(message)) return;
            if (!this.fromAnyChat && !isOfChat(this.client, message, this.chat)) return;
            if (isEmpty) this.gone.add(message.id);
            if (isEmpty && !isReply) return;
            (message as Api.Message)._finishInit(this.client, entities, this.chat);
            this.messages.set(message.id, message as Api.Message);
        };
        for (const item of updates ?? otherUpdates ?? (update ? [update] : [])) {
            if (item instanceof Api.UpdateMessageID) this.named.set(item.randomId!.toString(), item.id);
            else if ("message" in item) take(item.message as Api.TypeMessage);
            if (item instanceof Api.UpdateNewScheduledMessage) (item.message as Api.Message)._scheduled = true;
        }
        for (const message of messages ?? newMessages ?? []) take(message);
        return this;
    }

    get list(): (Api.Message | undefined)[] {
        return this.randomIds.map((randomId) => {
            const id = this.named.get(randomId);
            return id === undefined ? undefined : this.messages.get(id);
        });
    }

    get missing(): number {
        return this.list.filter((message) => !message).length;
    }

    get isEmpty(): boolean {
        return this.missing === this.randomIds.length;
    }

    get ids(): number[] {
        return this.randomIds.flatMap((randomId) => this.named.get(randomId) ?? []);
    }

    get unreadIds(): number[] {
        return this.ids.filter((id) => !this.messages.has(id));
    }

    get goneIds(): number[] {
        const { ids } = this;
        return [...this.gone].filter((id) => !ids.length || ids.includes(id));
    }
}
