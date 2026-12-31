import type bigInt from "big-integer";
import type { EntityLike } from "./define";
import { RecencyMap } from "./extensions/RecencyMap";
import { returnBigInt } from "./Helpers";
import { buildInputPeer, cachedPeerOf, type CachedPeer } from "./peers/cachedPeers";
import { getPeerId } from "./peers/peerIds";
import { PeerSegment } from "./peers/PeerSegment";
import { Api } from "./tl";

export interface CachePolicy {
    /**
     * Maximum number of cached peers, counted separately for users and
     * chats/channels. `0` or omitted - unlimited.
     */
    max?: number;
    /**
     * Peer lifetime in milliseconds since it was cached; an expired peer is
     * re-resolved on next access. `0` or omitted - never expires.
     */
    ttl?: number;
}

/**
 * Entity cache configuration:
 * omitted / `true` - default limits ({@link ENTITY_CACHE_DEFAULTS});
 * `false` - cache disabled, peers are resolved from the session store;
 * `{ max, ttl }` - custom policy, `{ max: 0 }` for an unbounded cache.
 */
export type EntityCacheOptions = boolean | CachePolicy;

export const ENTITY_CACHE_DEFAULTS = {
    max: 4096,
    ttl: 0,
} as const satisfies Required<CachePolicy>;

type PeerKey = bigInt.BigInteger | string | number;

interface SeenUser {
    messageId: number;
    channel?: CachedPeer;
}

export function* collectEntities(input: unknown): Generator<unknown> {
    if (Array.isArray(input)) {
        yield* input;
        return;
    }
    if (!input || typeof input !== "object") return;
    const group = input as { user?: unknown; chat?: unknown; channel?: unknown; chats?: unknown; users?: unknown; updates?: unknown };
    if (group.user != null) yield group.user;
    if (group.chat != null) yield group.chat;
    if (group.channel != null) yield group.channel;
    if (Array.isArray(group.chats)) yield* group.chats;
    if (Array.isArray(group.users)) yield* group.users;
    if (!Array.isArray(group.updates)) yield* collectEntities(group.updates);
}

export class EntityCache {
    private readonly enabled: boolean;
    private readonly max: number;
    private readonly users: PeerSegment;
    private readonly chats: PeerSegment;
    private readonly pinnedKeys = new Set<string>();
    private readonly seenUsers = new RecencyMap<SeenUser>();

    constructor(options?: EntityCacheOptions) {
        this.enabled = options !== false;
        const { max = 0, ttl = 0 }: CachePolicy = typeof options === "object" ? options : ENTITY_CACHE_DEFAULTS;
        this.max = max;
        this.users = new PeerSegment(max, ttl, this.pinnedKeys);
        this.chats = new PeerSegment(max, ttl, this.pinnedKeys);
    }

    get size(): number {
        return this.users.size + this.chats.size;
    }

    add(entities: unknown): void {
        if (!this.enabled) return;
        for (const entity of collectEntities(entities)) {
            try {
                const peer = cachedPeerOf(entity);
                if (!peer) continue;
                const key = getPeerId(entity as EntityLike);
                this.segmentOf(key).write(key, peer);
            } catch { }
        }
    }

    /** @hidden */
    addSeen(userId: bigInt.BigInteger, messageId: number, inputChannel?: Api.InputPeerChannel): void {
        if (!this.enabled) return;
        const channel = inputChannel && (this.read(getPeerId(inputChannel)) ?? cachedPeerOf(inputChannel));
        this.seenUsers.set(userId.toString(), { messageId, channel });
        if (this.max > 0 && this.seenUsers.size > this.max) this.seenUsers.deleteOldest();
    }

    /** @hidden */
    getSeen(userId: bigInt.BigInteger): { messageId: number; channel?: Api.TypeInputPeer } | undefined {
        const seen = this.seenUsers.get(userId.toString());
        return seen && { messageId: seen.messageId, channel: seen.channel && buildInputPeer(seen.channel) };
    }

    get(item: PeerKey | undefined): Api.TypeInputPeer {
        const found = this.find(item);
        if (!found) {
            throw new Error("No cached entity for the given key");
        }
        return buildInputPeer(found);
    }

    /** @hidden */
    getMarked(markedId: string): Api.TypeInputPeer | undefined {
        const found = this.enabled ? this.read(markedId) : undefined;
        return found && buildInputPeer(found);
    }

    has(item: PeerKey | undefined): boolean {
        try {
            return this.find(item) !== undefined;
        } catch {
            return false;
        }
    }

    delete(item: PeerKey | undefined): boolean {
        try {
            for (const key of this.candidateKeys(item)) {
                this.pinnedKeys.delete(key);
                this.seenUsers.delete(key);
                if (this.segmentOf(key).delete(key)) {
                    return true;
                }
            }
        } catch { }
        return false;
    }

    clear(): void {
        this.users.clear();
        this.chats.clear();
        this.pinnedKeys.clear();
        this.seenUsers.clear();
    }

    pin(markedId: PeerKey): void {
        if (!this.enabled) return;
        this.pinnedKeys.add(markedId.toString());
    }

    unpin(markedId: PeerKey): void {
        this.pinnedKeys.delete(markedId.toString());
    }

    private segmentOf(key: string): PeerSegment {
        return key.startsWith("-") ? this.chats : this.users;
    }

    private read(key: string): CachedPeer | undefined {
        return this.segmentOf(key).read(key);
    }

    private find(item: PeerKey | undefined): CachedPeer | undefined {
        if (!this.enabled) return undefined;
        const exact = item == undefined ? undefined : this.read(item.toString());
        if (exact) return exact;
        for (const key of this.candidateKeys(item)) {
            const cached = this.read(key);
            if (cached) {
                return cached;
            }
        }
        return undefined;
    }

    private *candidateKeys(item: PeerKey | undefined): Generator<string> {
        if (item == undefined) {
            throw new Error("No cached entity for the given key");
        }
        const id = returnBigInt(item);
        yield id.toString();
        if (id.isNegative()) {
            yield getPeerId(id);
            return;
        }
        yield "-" + id;
        yield getPeerId(new Api.PeerChannel({ channelId: id }));
    }
}
