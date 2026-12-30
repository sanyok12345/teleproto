import bigInt = require("big-integer");
import type { BigInteger } from "big-integer";
import type { EntitiesLike, EntityLike } from "../../../define";
import { getMinBigInt, TotalList } from "../../../Helpers";
import { RequestIter } from "../../../requestIter";
import { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { collectEntities, type EntityMap } from "../../updates/updateKinds";

const MAX_ADMIN_LOG_CHUNK_SIZE = 100;

/** Event filter for {@link TelegramClient.iterAdminLog}/{@link TelegramClient.getAdminLog}. Set only the event types you want. */
export interface AdminLogFilterParams {
    /** Join events, including joins via invite links. */
    join?: boolean;
    /** Leave events. */
    leave?: boolean;
    /** Invite events. */
    invite?: boolean;
    /** Ban events. */
    ban?: boolean;
    /** Unban events. */
    unban?: boolean;
    /** Kick events. */
    kick?: boolean;
    /** Unkick events. */
    unkick?: boolean;
    /** Admin promotion events. */
    promote?: boolean;
    /** Admin demotion events. */
    demote?: boolean;
    /** Info changes (title, about, photo…). */
    info?: boolean;
    /** Settings changes. */
    settings?: boolean;
    /** Message pin events. */
    pinned?: boolean;
    /** Message edit events. */
    edit?: boolean;
    /** Message delete events. */
    delete?: boolean;
    /** Group call events. */
    groupCall?: boolean;
    /** Invite link create/edit/revoke/delete events. */
    invites?: boolean;
    /** Message send events. */
    send?: boolean;
    /** Forum topic events. */
    forums?: boolean;
    /** Channel subscription extension events. */
    subExtend?: boolean;
    /** Admin custom-rank change events. */
    editRank?: boolean;
}

/** Parameters for {@link TelegramClient.iterAdminLog}/{@link TelegramClient.getAdminLog}. */
export interface AdminLogParams extends AdminLogFilterParams {
    /** How many events to retrieve. Defaults to all. */
    limit?: number;
    /** Search query to filter events. */
    search?: string;
    /** Only show events from these admins. */
    admins?: EntitiesLike;
    /** Minimum event ID. */
    minId?: BigInteger;
    /** Maximum event ID. */
    maxId?: BigInteger;
}

export class _AdminLogIter extends RequestIter {
    private entity?: Api.TypeInputPeer;
    private request?: Api.channels.GetAdminLog;

    async _init(params: { entity: EntityLike } & AdminLogParams) {
        const { entity, search, admins, minId, maxId, limit, ...events } = params;
        this.entity = await this.client.getInputEntity(entity);
        const adminPeers: Api.TypeInputPeer[] = [];
        for (const admin of admins || []) adminPeers.push(await this.client.getInputEntity(admin));
        this.request = new Api.channels.GetAdminLog({
            channel: this.entity,
            q: search || "",
            minId: minId ?? bigInt.zero,
            maxId: maxId ?? bigInt.zero,
            limit: 0,
            eventsFilter: Object.values(events).includes(true) ? new Api.ChannelAdminLogEventsFilter(events) : undefined,
            admins: admins ? adminPeers : undefined,
        });
    }

    async _loadNextChunk() {
        const { client, request } = this;
        if (!request) return true;
        request.limit = Math.min(this.left, MAX_ADMIN_LOG_CHUNK_SIZE);
        const { events, users, chats } = await client.invoke(request);
        if (!events.length) return true;
        request.maxId = getMinBigInt(events.map(({ id }) => id));
        const entities = collectEntities(users, chats);
        for (const event of events) {
            if (event.action instanceof Api.ChannelAdminLogEventActionEditMessage) this.finishEdit(event.action, entities);
            this.buffer?.push(event);
        }
        if (events.length < request.limit) return true;
    }

    private finishEdit({ prevMessage, newMessage }: Api.ChannelAdminLogEventActionEditMessage, entities: EntityMap) {
        try {
            for (const message of [prevMessage, newMessage] as Api.Message[]) message._finishInit(this.client, entities, this.entity);
        } catch {}
    }

    [Symbol.asyncIterator](): AsyncIterator<
        Api.ChannelAdminLogEvent,
        any,
        undefined
    > {
        return super[Symbol.asyncIterator]();
    }
}

/** @hidden */
export function iterAdminLog(
    client: TelegramClient,
    entity: EntityLike,
    params: AdminLogParams = {}
) {
    return new _AdminLogIter(client, params.limit ?? Number.MAX_SAFE_INTEGER, {}, {
        entity: entity,
        ...params,
    });
}

/** @hidden */
export async function getAdminLog(
    client: TelegramClient,
    entity: EntityLike,
    params: AdminLogParams = {}
) {
    return (await iterAdminLog(client, entity, params).collect()) as TotalList<
        Api.ChannelAdminLogEvent
    >;
}
