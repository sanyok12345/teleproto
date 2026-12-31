import { Api } from "../../tl";
import { RequestIter } from "../../requestIter";
import type { TelegramClient } from "../TelegramClient";
import * as utils from "../../Utils";
import { Dialog } from "../../tl/custom/dialog";
import { DateLike, EntityLike } from "../../define";
import { TotalList } from "../../Helpers";
import { collectEntities, type EntityMap } from "../../peers/entityMap";
import bigInt = require("big-integer");

const MAX_CHUNK_SIZE = 100;

function totalOf(page: Api.messages.TypeDialogs): number {
    return "count" in page ? page.count : page.dialogs.length;
}

function messageKey(peer: Api.TypePeer, messageId: number): string {
    return peer instanceof Api.PeerChannel ? `${peer.channelId}:${messageId}` : `${messageId}`;
}

export interface DialogsIterInterface {
    offsetDate: number;
    offsetId: number;
    offsetPeer: Api.TypePeer;
    ignorePinned: boolean;
    ignoreMigrated: boolean;
    folder: number;
    includeCommunities?: boolean;
}

/**
 * Async iterator over the user's dialogs (conversations).
 *
 * Fetches dialogs in chunks, supports date/ID offsets, folder filtering,
 * and can skip pinned or migrated chats. Used internally by `iterDialogs` / `getDialogs`.
 * @internal
 */
export class _DialogsIter<IncludeCommunities extends boolean = false> extends RequestIter {
    private request?: Api.messages.GetDialogs;
    private seen?: Set<string>;
    private filterDate?: number;
    private ignoreMigrated?: boolean;
    private lastOffset?: string;
    private includeCommunities = false;

    async _init({
        offsetDate,
        offsetId,
        offsetPeer,
        ignorePinned,
        ignoreMigrated,
        folder,
        includeCommunities,
    }: DialogsIterInterface) {
        this.request = new Api.messages.GetDialogs({
            offsetDate: offsetDate ?? 0,
            offsetId,
            offsetPeer,
            limit: 1,
            hash: bigInt.zero,
            excludePinned: ignorePinned,
            folderId: folder,
        });
        if (this.limit <= 0) {
            this.total = totalOf(await this.client.invoke(this.request));
            return true;
        }

        this.seen = new Set();
        this.filterDate = offsetDate;
        this.ignoreMigrated = ignoreMigrated;
        this.lastOffset = undefined;
        this.includeCommunities = !!includeCommunities;
    }
    [Symbol.asyncIterator](): AsyncIterator<Dialog<IncludeCommunities extends false ? Api.Dialog : Api.Dialog | Api.DialogCommunity>, any, undefined> {
        return super[Symbol.asyncIterator]();
    }

    async _loadNextChunk(): Promise<boolean | undefined> {
        const { request, seen } = this;
        if (!request || !seen || !this.buffer) return undefined;
        do {
            request.limit = Math.min(this.left, MAX_CHUNK_SIZE);
            const page = await this.client.invoke(request);
            if (page instanceof Api.messages.DialogsNotModified) return undefined;
            this.client.updateManager.startChannels(page.dialogs);
            this.total = totalOf(page);
            const entities = collectEntities(page.users, page.chats.filter((chat) => !(chat instanceof Api.ChatEmpty)));
            const messages = await this.readMessages(page.messages, entities);
            for (const item of page.dialogs) {
                const dialog = this.toDialog(item, seen, entities, messages);
                if (dialog) this.buffer.push(dialog);
            }
            if (!(await this.moveOn(request, page, entities, messages))) return true;
        } while (!this.buffer.length);
        return undefined;
    }

    private async readMessages(messages: Api.TypeMessage[], entities: EntityMap): Promise<Map<string, Api.Message>> {
        const { client } = this;
        const read = new Map<string, Api.Message>();
        for (const message of messages as Api.Message[]) {
            try {
                message._finishInit(client, entities, undefined);
            } catch (error) {
                client._log.error(`Got error while trying to finish init message with id ${message.id}`, error);
                if (client._errorHandler) await client._errorHandler(error as Error);
            }
            read.set(messageKey(message.peerId, message.id), message);
        }
        return read;
    }

    private toDialog(
        item: Api.TypeDialog,
        seen: Set<string>,
        entities: EntityMap,
        messages: Map<string, Api.Message>
    ): Dialog<Api.Dialog | Api.DialogCommunity> | undefined {
        if (item instanceof Api.DialogFolder) return undefined;
        const isCommunity = item instanceof Api.DialogCommunity;
        if (isCommunity && !this.includeCommunities) return undefined;
        const message = isCommunity ? undefined : messages.get(messageKey(item.peer, item.topMessage));
        if (this.filterDate != undefined && !isCommunity) {
            const date = message?.date;
            if (date == undefined || date > this.filterDate) return undefined;
        }

        const peerId = utils.getPeerId(isCommunity ? new Api.PeerChannel({ channelId: item.communityId }) : item.peer);
        if (seen.has(peerId)) return undefined;
        seen.add(peerId);
        if (!entities.has(peerId)) return undefined;
        const dialog = new Dialog(this.client, item, entities, message);
        const isMigrated = dialog.entity instanceof Api.Chat && !!dialog.entity.migratedTo;
        return this.ignoreMigrated && isMigrated ? undefined : dialog;
    }

    private async moveOn(
        request: Api.messages.GetDialogs,
        page: Exclude<Api.messages.TypeDialogs, Api.messages.DialogsNotModified>,
        entities: EntityMap,
        messages: Map<string, Api.Message>
    ): Promise<boolean> {
        if (page.dialogs.length < request.limit || !(page instanceof Api.messages.DialogsSlice)) return false;
        const last = [...page.dialogs].reverse().find((dialog): dialog is Api.Dialog => dialog instanceof Api.Dialog);
        if (!last) {
            if (request.excludePinned) return false;
            request.excludePinned = true;
            return true;
        }
        const { peer, topMessage } = last;
        const peerId = utils.getPeerId(peer);
        const entity = entities.get(peerId);
        const offsetPeer = entity ? utils.getInputPeer(entity) : await this.client.getInputEntity(peer);
        const offset = `${peerId}:${topMessage}`;
        if (this.lastOffset === offset) return false;
        this.lastOffset = offset;
        const message = messages.get(messageKey(peer, topMessage));
        request.excludePinned = true;
        request.offsetId = topMessage;
        request.offsetDate = message ? message.date : 0;
        request.offsetPeer = offsetPeer;
        return true;
    }
}

/** Parameters for {@link TelegramClient.iterDialogs} and {@link TelegramClient.getDialogs}. */
export interface IterDialogsParams<IncludeCommunities extends boolean = false> {
    /** Include community rows; defaults to false to preserve conversation-only results. */
    includeCommunities?: IncludeCommunities;
    /**
     * How many dialogs to retrieve at most, all of them when left out.
     * That may take whole minutes if you have hundreds of dialogs, as Telegram tells the library to slow down through a `FloodWaitError`.
     */
    limit?: number;
    /** The offset date of last message of dialog to be used. */
    offsetDate?: DateLike;
    /** The message ID to be used as offset. */
    offsetId?: number;
    /** The peer to be used as offset. Defaults to no offset. */
    offsetPeer?: EntityLike;
    /** Whether pinned dialogs should be ignored. When set to `true`, these won't be yielded at all. */
    ignorePinned?: boolean;
    /** Whether to skip chats that have been migrated to a supergroup, as official applications do. By default all your chats are returned. */
    ignoreMigrated?: boolean;
    /**
     * The folder from which the dialogs should be retrieved.
     * - If left unspecified, all dialogs (including those from folders) are returned.
     * - If set to 0, all dialogs that don't belong to any folder are returned.
     * - If set to a folder number like 1, only those from said folder are returned. Telegram assigns the folder ID 1 to archived chats.
     */
    folder?: number;
    /** Alias for `folder`: `false` implies `folder: 0` and `true` implies `folder: 1`. */
    archived?: boolean;
}

/** @hidden */
export function iterDialogs<IncludeCommunities extends boolean = false>(
    client: TelegramClient,
    {
        limit = undefined,
        offsetDate = undefined,
        offsetId = 0,
        offsetPeer = new Api.InputPeerEmpty(),
        ignorePinned = false,
        ignoreMigrated = false,
        folder = undefined,
        archived = undefined,
        includeCommunities,
    }: IterDialogsParams<IncludeCommunities>
): _DialogsIter<IncludeCommunities> {
    if (archived != undefined) {
        folder = archived ? 1 : 0;
    }

    return new _DialogsIter<IncludeCommunities>(
        client,
        limit,
        {},
        {
            offsetDate,
            offsetId,
            offsetPeer,
            ignorePinned,
            ignoreMigrated,
            folder,
            includeCommunities,
        }
    );
}

/** @hidden */
export async function getDialogs<IncludeCommunities extends boolean = false>(
    client: TelegramClient,
    params: IterDialogsParams<IncludeCommunities>
): Promise<TotalList<Dialog<IncludeCommunities extends false ? Api.Dialog : Api.Dialog | Api.DialogCommunity>>> {
    return (await client.iterDialogs(params).collect()) as TotalList<Dialog<IncludeCommunities extends false ? Api.Dialog : Api.Dialog | Api.DialogCommunity>>;
}
