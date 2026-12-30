import bigInt = require("big-integer");
import type { EntityLike } from "../define";
import { castError } from "../errors/castError";
import { returnBigInt, unionId } from "../Helpers";
import { Api } from "../tl/api";
import { findInputPeer } from "./inputPeers";

const CHANNEL_ID_OFFSET = bigInt("1000000000000");
const MIN_MARKED_ID = bigInt("-4000000000000");
const LEGACY_CHANNEL_MARK = /^-100([1-9]\d*)$/;

export function getPeer(peer: EntityLike | any): any {
    if (!peer) throw castError(peer, "undefined");
    if (typeof peer === "string") throw castError(peer, "peer");
    if (typeof peer === "number" || typeof peer === "bigint" || bigInt.isInstance(peer)) return peerOfMarkedId(returnBigInt(peer));
    if (peer.SUBCLASS_OF_ID === unionId("Peer")) return peer;
    if (
        peer instanceof Api.contacts.ResolvedPeer ||
        peer instanceof Api.InputNotifyPeer ||
        peer instanceof Api.TopPeer ||
        peer instanceof Api.Dialog ||
        peer instanceof Api.DialogPeer
    ) {
        return peer.peer;
    }
    if (peer instanceof Api.UserFull) return new Api.PeerUser({ userId: peer.id });
    if (peer instanceof Api.ChannelFull || peer instanceof Api.CommunityFull) return new Api.PeerChannel({ channelId: peer.id });
    if (peer instanceof Api.DialogCommunity || peer instanceof Api.DialogPeerCommunity || peer instanceof Api.NotifyCommunity) {
        return new Api.PeerChannel({ channelId: peer.communityId });
    }
    if (peer instanceof Api.InputDialogPeerCommunity || peer instanceof Api.InputNotifyCommunity) return peerOfCommunity(peer);
    const isParticipant = peer.SUBCLASS_OF_ID === unionId("ChatParticipant") || peer.SUBCLASS_OF_ID === unionId("ChannelParticipant");
    if (isParticipant && "userId" in peer) return new Api.PeerUser({ userId: peer.userId });
    return peerOfInputPeer(findInputPeer(peer, false, false) ?? peer);
}

function peerOfMarkedId(markedId: bigInt.BigInteger): Api.TypePeer {
    const [id, kind] = resolveId(markedId);
    if (kind === Api.PeerChannel) return new Api.PeerChannel({ channelId: id });
    return kind === Api.PeerChat ? new Api.PeerChat({ chatId: id }) : new Api.PeerUser({ userId: id });
}

function peerOfCommunity(owner: Api.InputDialogPeerCommunity | Api.InputNotifyCommunity): Api.TypePeer {
    try {
        return getPeer(owner.community);
    } catch {
        throw castError(owner, "peer");
    }
}

function peerOfInputPeer(peer: unknown): Api.TypePeer {
    if (peer instanceof Api.InputPeerUser || peer instanceof Api.InputPeerUserFromMessage) return new Api.PeerUser({ userId: peer.userId });
    if (peer instanceof Api.InputPeerChat) return new Api.PeerChat({ chatId: peer.chatId });
    if (peer instanceof Api.InputPeerChannel || peer instanceof Api.InputPeerChannelFromMessage) {
        return new Api.PeerChannel({ channelId: peer.channelId });
    }
    throw castError(peer, "peer");
}

/**
 * Turns the given peer into its marked ID.
 *
 * The mark is the one of the Bot API and shows the kind of the peer:
 * - a user is `userId`
 * - a chat is `-chatId`
 * - a channel is `-(1000000000000 + channelId)`
 *
 * {@link resolveId} gives the original ID and the class of the peer back.
 * @param peer
 * @param addMark - `false` returns the ID without the mark
 */
export function getPeerId(peer: EntityLike, addMark = true): string {
    const entity = peer as Exclude<EntityLike, bigInt.BigInteger | string | number> | undefined;
    switch (entity?.className) {
        case "User":
            return entity.id.toString();
        case "PeerUser":
        case "InputPeerUser":
            return entity.userId.toString();
        case "PeerChat":
        case "InputPeerChat":
            return chatIdOf(entity.chatId, addMark).toString();
        case "Channel":
            return channelIdOf(entity.id, addMark).toString();
        case "PeerChannel":
        case "InputPeerChannel":
            return channelIdOf(entity.channelId, addMark).toString();
        case "InputPeerSelf":
            throw castError(peer, "int (you might want to use client.get_peer_id)");
    }
    const markedId = typeof peer === "string" ? parseID(peer) : peer;
    if (bigInt.isInstance(markedId)) {
        const [id, kind] = resolveId(markedId);
        if (!addMark) return id.toString();
        return (kind === Api.PeerChannel ? markChannelId(id) : markedId).toString();
    }
    const known = peerWithId(peer);
    if (known instanceof Api.PeerUser) return known.userId.toString();
    if (known instanceof Api.PeerChat) return chatIdOf(known.chatId, addMark).toString();
    if (typeof known === "object" && "channelId" in known) return channelIdOf(known.channelId, addMark).toString();
    throw castError(known, "int");
}

function peerWithId(peer: EntityLike): any {
    try {
        return getPeer(peer);
    } catch {
        throw castError(peer, "int");
    }
}

function chatIdOf(value: bigInt.BigInteger, addMark: boolean): bigInt.BigInteger {
    const chatId = unmarkedId(value);
    return addMark ? chatId.negate() : chatId;
}

function channelIdOf(value: bigInt.BigInteger, addMark: boolean): bigInt.BigInteger {
    const channelId = unmarkedId(value);
    return addMark ? markChannelId(channelId) : channelId;
}

function unmarkedId(value: bigInt.BigInteger): bigInt.BigInteger {
    const id = returnBigInt(value);
    return id.isNegative() ? resolveId(id)[0] : id;
}

/** @hidden */
export function getMarkedId(peer: EntityLike): bigInt.BigInteger {
    if (peer instanceof Api.PeerUser) return returnBigInt(peer.userId);
    if (peer instanceof Api.PeerChannel) return channelIdOf(peer.channelId, true);
    return returnBigInt(getPeerId(peer));
}

function markChannelId(channelId: bigInt.BigInteger): bigInt.BigInteger {
    return channelId.add(CHANNEL_ID_OFFSET).negate();
}

/** Returns the original ID of a marked ID and the class of its {@link Api.TypePeer}. */
export function resolveId(
    markedId: bigInt.BigInteger
): [
    bigInt.BigInteger,
    typeof Api.PeerUser | typeof Api.PeerChannel | typeof Api.PeerChat
] {
    if (markedId.greaterOrEquals(bigInt.zero)) return [markedId, Api.PeerUser];
    const id = markedId.negate();
    if (id.lesserOrEquals(CHANNEL_ID_OFFSET)) return [id, Api.PeerChat];
    const legacy = markedId.lesser(MIN_MARKED_ID) ? LEGACY_CHANNEL_MARK.exec(markedId.toString()) : null;
    return [legacy ? bigInt(legacy[1]) : id.minus(CHANNEL_ID_OFFSET), Api.PeerChannel];
}

/** Parses the text of an ID, or returns `undefined` if it is not one. */
export function parseID(id: string) {
    return /^-?\d+$/.test(id) ? bigInt(id) : undefined;
}
