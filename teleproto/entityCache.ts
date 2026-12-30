import { findInputPeer, getPeerId } from "./Utils";
import { returnBigInt } from "./Helpers";
import { Api } from "./tl";
import type bigInt from "big-integer";
import type { EntityLike } from "./define";
import { RecencyMap } from "./extensions/RecencyMap";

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

type CachedPeer =
    | { readonly kind: "self" }
    | { readonly kind: "user"; readonly id: bigInt.BigInteger; readonly hash: bigInt.BigInteger }
    | { readonly kind: "chat"; readonly id: bigInt.BigInteger }
    | { readonly kind: "channel"; readonly id: bigInt.BigInteger; readonly hash: bigInt.BigInteger }
    | { readonly kind: "raw"; readonly peer: Api.TypeInputPeer };

interface CacheEntry {
    peer: CachedPeer;
    writtenAt: number;
}

function toCachedPeer(peer: Api.TypeInputPeer): CachedPeer {
    if (peer instanceof Api.InputPeerUser) {
        return { kind: "user", id: peer.userId, hash: peer.accessHash };
    }
    if (peer instanceof Api.InputPeerChat) {
        return { kind: "chat", id: peer.chatId };
    }
    if (peer instanceof Api.InputPeerChannel) {
        return { kind: "channel", id: peer.channelId, hash: peer.accessHash };
    }
    if (peer instanceof Api.InputPeerSelf) {
        return { kind: "self" };
    }
    return { kind: "raw", peer };
}

function cachedPeerOf(entity: unknown): CachedPeer | undefined {
    if (entity instanceof Api.User && !entity.self && entity.accessHash != null && !entity.min) {
        return { kind: "user", id: entity.id, hash: entity.accessHash };
    }
    if (entity instanceof Api.Channel && entity.accessHash != null && !entity.min) {
        return { kind: "channel", id: entity.id, hash: entity.accessHash };
    }
    const peer = findInputPeer(entity);
    return peer && toCachedPeer(peer);
}

function buildInputPeer(cached: CachedPeer): Api.TypeInputPeer {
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
        default:
            return assertNever(cached);
    }
}

function assertNever(value: never): never {
    throw new Error(`Unhandled cached peer: ${JSON.stringify(value)}`);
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
    private readonly ttl: number;
    private readonly users = new RecencyMap<CacheEntry>();
    private readonly chats = new RecencyMap<CacheEntry>();
    private readonly pinnedKeys = new Set<string>();

    constructor(options?: EntityCacheOptions) {
        this.enabled = options !== false;
        const policy = typeof options === "object" ? options : ENTITY_CACHE_DEFAULTS;
        this.max = Math.max(0, policy.max ?? 0);
        this.ttl = Math.max(0, policy.ttl ?? 0);
    }

    get size(): number {
        return this.users.size + this.chats.size;
    }

    add(entities: unknown): void {
        if (!this.enabled) return;
        for (const entity of collectEntities(entities)) {
            try {
                const peer = cachedPeerOf(entity);
                if (peer) this.write(getPeerId(entity as EntityLike), peer);
            } catch { }
        }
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
                if (this.getSegment(key).delete(key)) {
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
    }

    pin(markedId: PeerKey): void {
        if (!this.enabled) return;
        this.pinnedKeys.add(markedId.toString());
    }

    unpin(markedId: PeerKey): void {
        this.pinnedKeys.delete(markedId.toString());
    }

    private getSegment(key: string): RecencyMap<CacheEntry> {
        return key.startsWith("-") ? this.chats : this.users;
    }

    private write(key: string, peer: CachedPeer): void {
        const segment = this.getSegment(key);
        segment.set(key, { peer, writtenAt: this.ttl > 0 ? Date.now() : 0 });
        this.prune(segment);
    }

    private read(key: string): CachedPeer | undefined {
        const segment = this.getSegment(key);
        const entry = segment.get(key);
        if (!entry) return undefined;
        if (this.ttl > 0 && this.isExpired(key, entry, Date.now())) {
            segment.delete(key);
            return undefined;
        }
        segment.renew(key);
        return entry.peer;
    }

    private isExpired(key: string, entry: CacheEntry, now: number): boolean {
        return this.ttl > 0 && now - entry.writtenAt > this.ttl && !this.pinnedKeys.has(key);
    }

    private prune(segment: RecencyMap<CacheEntry>): void {
        if (this.ttl > 0) {
            const now = Date.now();
            for (const [key, entry] of segment) {
                if (this.pinnedKeys.has(key)) continue;
                if (!this.isExpired(key, entry, now)) break;
                segment.delete(key);
            }
        }
        if (this.max > 0 && segment.size > this.max) {
            for (const [key] of segment) {
                if (this.pinnedKeys.has(key)) continue;
                segment.delete(key);
                if (segment.size <= this.max) break;
            }
        }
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
