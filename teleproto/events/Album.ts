import { DefaultEventInterface, EventBuilder, EventCommon } from "./common";
import { Entity, EntityLike } from "../define";
import { Api } from "../tl";
import type { TelegramClient } from "../client/TelegramClient";
import { StopPropagation } from "../client/updates/StopPropagation";
import { reportHandlerError } from "../client/updates/reportHandlerError";

const _ALBUM_DELAY = 500; // 0.5 sec
const ids = new WeakMap<object, number>();
let lastId = 0;

/**
 * Occurs whenever an album (multiple grouped messages with media) arrive.
 * @example
 * ```ts
 * // Albums are basically a list of messages. so event is a list
 *   async function listenForAlbums(event: AlbumEvent) {
 *       const messages = event.messages;
 *       for (const message of messages){
 *           console.log("Caption is",message.text);
 *           console.log("Message id is",message.id);
 *           console.log("Chat id is",message.chatId);
 *       }
 *   }
 * // adds an event handler for new messages
 * client.addEventHandler(listenForAlbums, new Album({}));
 * ```
 */
export class Album extends EventBuilder {
    func?: { (event: Album): boolean };

    constructor(albumParams: DefaultEventInterface) {
        let { chats, func, blacklistChats = false } = albumParams;
        super({ chats, blacklistChats, func });
    }

    build(update: Api.TypeUpdate, dispatch?: CallableFunction): any {
        if (!dispatch || !("message" in update && update.message instanceof Api.Message)) {
            return;
        }

        const groupedId = update.message.groupedId;
        if (!groupedId) {
            return;
        }
        const client = this.client!;
        const albums = client._ALBUMS;
        const key = `${groupedId}:${idOf(this)}:${idOf(dispatch)}`;
        const [timer, updates] = albums.get(key) ?? [undefined, [] as Api.TypeUpdate[]];
        clearTimeout(timer);
        updates.push(update);
        albums.set(key, [
            setTimeout(() => {
                albums.delete(key);
                void deliver(client, updates, dispatch);
            }, _ALBUM_DELAY),
            updates,
        ]);
    }
}

function idOf(owner: object): number {
    let id = ids.get(owner);
    if (!id) ids.set(owner, (id = ++lastId));
    return id;
}

async function deliver(client: TelegramClient, updates: Api.TypeUpdate[], dispatch: CallableFunction): Promise<void> {
    try {
        const messages = updates.map((update) => (update as Api.UpdateNewMessage).message as Api.Message);
        const event = new AlbumEvent(messages, updates);
        event._setClient(client);
        event._entities = messages[0]._entities!;
        await dispatch(event);
    } catch (error) {
        if (!(error instanceof StopPropagation)) await reportHandlerError(client, error);
    }
}

export class AlbumEvent extends EventCommon {
    messages: Api.Message[];
    originalUpdates: (Api.TypeUpdate & { _entities?: Map<string, Entity> })[];

    constructor(messages: Api.Message[], originalUpdates: Api.TypeUpdate[]) {
        super({
            msgId: messages[0].id,
            chatPeer: messages[0].peerId,
            broadcast: messages[0].post,
        });
        this.originalUpdates = originalUpdates;
        this.messages = messages;
    }

    _setClient(client: TelegramClient) {
        super._setClient(client);
        for (let i = 0; i < this.messages.length; i++) {
            try {
                // todo make sure this never fails
                this.messages[i]._finishInit(
                    client,
                    this.originalUpdates[i]._entities || new Map(),
                    undefined
                );
            } catch (e) {
                client._log.error(
                    "Got error while trying to finish init message with id " +
                        this.messages[i].id,
                    e
                );
                if (client._errorHandler) {
                    client._errorHandler(e as Error);
                }
            }
        }
    }
}
