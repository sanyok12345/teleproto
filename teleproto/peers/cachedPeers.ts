import type bigInt from "big-integer";
import { Api } from "../tl/api";
import { findInputPeer } from "./inputPeers";

export type CachedPeer =
    | { readonly kind: "self" }
    | { readonly kind: "user"; readonly id: bigInt.BigInteger; readonly hash: bigInt.BigInteger }
    | { readonly kind: "chat"; readonly id: bigInt.BigInteger }
    | { readonly kind: "channel"; readonly id: bigInt.BigInteger; readonly hash: bigInt.BigInteger }
    | { readonly kind: "raw"; readonly peer: Api.TypeInputPeer };

function toCachedPeer(peer: Api.TypeInputPeer): CachedPeer {
    if (peer instanceof Api.InputPeerUser) return { kind: "user", id: peer.userId, hash: peer.accessHash };
    if (peer instanceof Api.InputPeerChat) return { kind: "chat", id: peer.chatId };
    if (peer instanceof Api.InputPeerChannel) return { kind: "channel", id: peer.channelId, hash: peer.accessHash };
    return peer instanceof Api.InputPeerSelf ? { kind: "self" } : { kind: "raw", peer };
}

export function cachedPeerOf(entity: unknown): CachedPeer | undefined {
    if (entity instanceof Api.User && !entity.self && entity.accessHash != null && !entity.min) {
        return { kind: "user", id: entity.id, hash: entity.accessHash };
    }
    if (entity instanceof Api.Channel && entity.accessHash != null && !entity.min) {
        return { kind: "channel", id: entity.id, hash: entity.accessHash };
    }
    const peer = findInputPeer(entity);
    return peer && toCachedPeer(peer);
}

export function buildInputPeer(cached: CachedPeer): Api.TypeInputPeer {
    switch (cached.kind) {
        case "self":
            return new Api.InputPeerSelf();
        case "user":
            return new Api.InputPeerUser({ userId: cached.id, accessHash: cached.hash });
        case "chat":
            return new Api.InputPeerChat({ chatId: cached.id });
        case "channel":
            return new Api.InputPeerChannel({ channelId: cached.id, accessHash: cached.hash });
        case "raw":
            return cached.peer;
    }
}
