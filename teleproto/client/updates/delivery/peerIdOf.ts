import type bigInt from "big-integer";
import { getPeerId } from "../../../peers/peerIds";
import { Api } from "../../../tl";

interface ChatFields {
    peer?: Api.TypePeer | Api.TypeDialogPeer | Api.TypeNotifyPeer;
    message?: { peerId?: Api.TypePeer };
    channelId?: bigInt.BigInteger;
    chatId?: bigInt.BigInteger;
    userId?: bigInt.BigInteger;
}

function innerPeer(peer: ChatFields["peer"]): Api.TypePeer | undefined {
    switch (peer?.className) {
        case "DialogPeer":
        case "NotifyPeer":
            return peer.peer;
        case "DialogPeerCommunity":
        case "NotifyCommunity":
            return new Api.PeerChannel({ channelId: peer.communityId });
        case "PeerUser":
        case "PeerChat":
        case "PeerChannel":
            return peer;
    }
    return undefined;
}

function peerOf({ message, peer, channelId, chatId, userId }: ChatFields): Api.TypePeer | undefined {
    const named = message?.peerId ?? innerPeer(peer);
    if (named) return named;
    if (channelId) return new Api.PeerChannel({ channelId });
    if (chatId) return new Api.PeerChat({ chatId });
    return userId && new Api.PeerUser({ userId });
}

export function peerIdOf(update: unknown): string | undefined {
    const peer = peerOf((update ?? {}) as ChatFields);
    return peer && getPeerId(peer);
}
