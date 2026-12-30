import bigInt = require("big-integer");
import type { Entity, EntityLike } from "../define";
import type { EntityCache } from "../entityCache";
import { castError } from "../errors/castError";
import { unionId } from "../Helpers";
import { Api } from "../tl/api";

/**
 * Gets the input peer for the given entity (user, chat or channel).
 *
 * Throws if the entity is of another kind. Also throws if `checkHash` is set and the access hash of the user or
 * channel is missing or belongs to `min` information, because such a hash cannot be used for general purposes.
 *
 * `checkHash` is ignored for an input peer, which is returned as it is. This is the way to get entities with an
 * access hash of 0.
 *
 * @param entity
 * @param allowSelf - whether your own account becomes {@link Api.InputPeerSelf}
 * @param checkHash
 */
export function getInputPeer(
    entity: any,
    allowSelf = true,
    checkHash = true
): Api.TypeInputPeer {
    if (entity.SUBCLASS_OF_ID === undefined) {
        if (allowSelf && "inputEntity" in entity) return entity.inputEntity;
        if ("entity" in entity) return getInputPeer(entity.entity);
        throw castError(entity, "InputPeer");
    }
    const peer = findInputPeer(entity, allowSelf, checkHash);
    if (peer) return peer;
    if (entity instanceof Api.User) throw new Error("User without accessHash or min cannot be input");
    if (entity instanceof Api.Channel || entity instanceof Api.Community) {
        throw new TypeError("Channel without accessHash or min info cannot be input");
    }
    throw castError(entity, "InputPeer");
}

/** @hidden */
export function findInputPeer(entity: any, allowSelf = true, checkHash = true): Api.TypeInputPeer | undefined {
    if (entity?.SUBCLASS_OF_ID === unionId("InputPeer")) return entity;
    if (entity instanceof Api.User) {
        if (entity.self && allowSelf) return new Api.InputPeerSelf();
        if (checkHash && (entity.accessHash == null || entity.min)) return undefined;
        return new Api.InputPeerUser({ userId: entity.id, accessHash: entity.accessHash || bigInt.zero });
    }
    if (entity instanceof Api.Channel || entity instanceof Api.Community) {
        if (checkHash && (entity.accessHash == null || entity.min)) return undefined;
        return new Api.InputPeerChannel({ channelId: entity.id, accessHash: entity.accessHash || bigInt.zero });
    }
    if (entity instanceof Api.ChannelForbidden || entity instanceof Api.CommunityForbidden) {
        return new Api.InputPeerChannel({ channelId: entity.id, accessHash: entity.accessHash || bigInt.zero });
    }
    if (
        entity instanceof Api.Chat ||
        entity instanceof Api.ChatEmpty ||
        entity instanceof Api.ChatForbidden ||
        entity instanceof Api.ChatFull
    ) {
        return new Api.InputPeerChat({ chatId: entity.id });
    }
    if (entity instanceof Api.PeerChat) return new Api.InputPeerChat({ chatId: entity.chatId });
    if (entity instanceof Api.InputUser) {
        return new Api.InputPeerUser({ userId: entity.userId, accessHash: entity.accessHash });
    }
    if (entity instanceof Api.InputUserSelf) return new Api.InputPeerSelf();
    if (entity instanceof Api.InputChannel) {
        return new Api.InputPeerChannel({ channelId: entity.channelId, accessHash: entity.accessHash });
    }
    return entity instanceof Api.UserEmpty ? new Api.InputPeerEmpty() : undefined;
}

export function _getEntityPair(
    entityId: string,
    entities: Map<string, Entity>,
    cache: EntityCache,
    getInputPeerFunction: any = findInputPeer
): [Entity?, Api.TypeInputPeer?] {
    const entity = entities.get(entityId);
    let inputEntity: Api.TypeInputPeer | undefined;
    try {
        inputEntity = cache.getMarked(entityId) ?? getInputPeerFunction(entity);
    } catch {}
    return [entity, inputEntity];
}

/**
 * Similar to {@link getInputPeer}, but for input channels.
 *
 * Does not check whether the access hash can be used for general purposes.
 * Use `getInputChannel(getInputPeer(channel))` for that.
 */
export function getInputChannel(entity: EntityLike): Api.TypeInputChannel {
    if ((entity as Api.TypeInputChannel).SUBCLASS_OF_ID === unionId("InputChannel")) return entity as Api.TypeInputChannel;
    if (
        entity instanceof Api.Channel ||
        entity instanceof Api.ChannelForbidden ||
        entity instanceof Api.Community ||
        entity instanceof Api.CommunityForbidden
    ) {
        return new Api.InputChannel({ channelId: entity.id, accessHash: entity.accessHash || bigInt.zero });
    }
    if (entity instanceof Api.InputPeerChannel) {
        return new Api.InputChannel({ channelId: entity.channelId, accessHash: entity.accessHash });
    }
    if (entity instanceof Api.InputPeerChannelFromMessage) {
        return new Api.InputChannelFromMessage({ peer: entity.peer, msgId: entity.msgId, channelId: entity.channelId });
    }
    throw castError(entity, "InputChannel");
}

/**
 * Similar to {@link getInputPeer}, but for input users.
 *
 * Does not check whether the access hash can be used for general purposes.
 * Use `getInputUser(getInputPeer(user))` for that.
 */
export function getInputUser(entity: EntityLike): Api.TypeInputUser {
    if ((entity as Api.TypeInputUser).SUBCLASS_OF_ID === unionId("InputUser")) return entity as Api.TypeInputUser;
    if (entity instanceof Api.User) {
        if (entity.self) return new Api.InputUserSelf();
        return new Api.InputUser({ userId: entity.id, accessHash: entity.accessHash || bigInt.zero });
    }
    if (entity instanceof Api.InputPeerSelf) return new Api.InputUserSelf();
    if (entity instanceof Api.UserEmpty || entity instanceof Api.InputPeerEmpty) return new Api.InputUserEmpty();
    if (entity instanceof Api.InputPeerUser) {
        return new Api.InputUser({ userId: entity.userId, accessHash: entity.accessHash });
    }
    if (entity instanceof Api.InputPeerUserFromMessage) {
        return new Api.InputUserFromMessage({ userId: entity.userId, peer: entity.peer, msgId: entity.msgId });
    }
    throw castError(entity, "InputUser");
}

/** Similar to {@link getInputPeer}, but for input dialog peers. */
export function getInputDialog(dialog: any): Api.TypeInputDialogPeer {
    if (dialog.inputDialog) return dialog.inputDialog;
    if (dialog.SUBCLASS_OF_ID === unionId("InputDialogPeer")) return dialog;
    if (dialog instanceof Api.Community || dialog instanceof Api.CommunityForbidden) {
        return new Api.InputDialogPeerCommunity({ community: getInputChannel(getInputPeer(dialog)) });
    }
    const peer = findInputPeer(dialog);
    if (!peer) throw castError(dialog, "InputDialogPeer");
    return new Api.InputDialogPeer({ peer });
}
