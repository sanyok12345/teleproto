import { Api } from "../../../tl";
import type { EntityLike } from "../../../define";
import { RequestIter } from "../../../requestIter";
import { _EntityType, _entityType } from "../../../Helpers";
import { getPeerId } from "../../../Utils";
import { collectEntities } from "../../updates/updateKinds";

const MAX_CHUNK_SIZE = 100;
const IDS_WITHOUT_PAUSE = 300;
const IDS_PAUSE_S = 10;

interface IDsIterInterface {
    entity: EntityLike;
    ids: Api.TypeInputMessage[];
}

export class _IDsIter extends RequestIter {
    _ids?: Api.TypeInputMessage[];
    _offset?: number;
    _ty: number | undefined;
    private _entity: Api.TypeInputPeer | undefined;

    async _init({ entity, ids }: IDsIterInterface) {
        this.total = ids.length;
        this._ids = this.reverse ? [...ids].reverse() : ids;
        this._offset = 0;
        this._entity = entity ? await this.client.getInputEntity(entity) : undefined;
        this._ty = this._entity ? _entityType(this._entity) : undefined;
        if (!this.waitTime) this.waitTime = this.limit > IDS_WITHOUT_PAUSE ? IDS_PAUSE_S : 0;
    }

    [Symbol.asyncIterator](): AsyncIterator<Api.Message, any, undefined> {
        return super[Symbol.asyncIterator]();
    }

    async _loadNextChunk() {
        const ids = this._ids!.slice(this._offset, this._offset! + MAX_CHUNK_SIZE);
        if (!ids.length) return false;
        this._offset! += MAX_CHUNK_SIZE;
        const isChannel = this._ty === _EntityType.CHANNEL;
        const page = isChannel ? await this.askChannel(ids) : await this.client.invoke(new Api.messages.GetMessages({ id: ids }));
        const chatId = this._entity && !isChannel ? await this.client.getPeerId(this._entity) : undefined;
        if (page instanceof Api.messages.MessagesNotModified) {
            this.buffer?.push(...Array(ids.length));
            return;
        }
        const entities = collectEntities(page.users, page.chats);
        for (const message of page.messages) {
            if (message instanceof Api.MessageEmpty || (chatId && getPeerId(message.peerId) !== chatId)) {
                this.buffer?.push(undefined);
                continue;
            }
            const found = message as Api.Message;
            found._finishInit(this.client, entities, this._entity);
            found._entities = entities;
            this.buffer?.push(found);
        }
    }

    private async askChannel(id: Api.TypeInputMessage[]): Promise<Api.messages.TypeMessages> {
        try {
            return await this.client.invoke(new Api.channels.GetMessages({ channel: this._entity, id }));
        } catch (error) {
            if ((error as { errorMessage?: string }).errorMessage !== "MESSAGE_IDS_EMPTY") throw error;
            return new Api.messages.MessagesNotModified({ count: id.length });
        }
    }
}
