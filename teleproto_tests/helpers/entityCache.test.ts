import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { EntityCache } from "../../teleproto/entityCache";
import { channel, channelMark, chat, user } from "../sessions/people";

afterEach(() => {
    vi.useRealTimers();
});

test("evicts the least recently read peer in each segment independently", () => {
    const cache = new EntityCache({ max: 2 });
    cache.add({ users: [user(1), user(2)], chats: [chat(7), channel(8)] });
    cache.get(1);
    cache.add([user(3), channel(9)]);
    expect(cache.size).toBe(4);
    expect(cache.has(2)).toBe(false);
    expect(cache.has(-7)).toBe(false);
    expect(cache.get(1)).toBeInstanceOf(Api.InputPeerUser);
    expect(cache.get(channelMark(8))).toBeInstanceOf(Api.InputPeerChannel);
});

test("expiration is measured from writes and pinned peers survive until unpinned", () => {
    vi.useFakeTimers({ now: 1000 });
    const cache = new EntityCache({ max: 2, ttl: 100 });
    cache.pin(1);
    cache.add([user(1), user(2), user(3)]);
    expect(cache.has(2)).toBe(false);
    vi.advanceTimersByTime(80);
    expect(cache.has(3)).toBe(true);
    vi.advanceTimersByTime(21);
    expect(cache.has(3)).toBe(false);
    expect(cache.has(1)).toBe(true);
    cache.unpin(1);
    expect(cache.has(1)).toBe(false);
    expect(cache.size).toBe(0);
});

test("disabled caches store nothing and reads cannot mutate cached hashes", () => {
    const disabled = new EntityCache(false);
    disabled.add([user(1)]);
    expect(disabled.size).toBe(0);
    const cache = new EntityCache();
    cache.add([user(1)]);
    (cache.get(1) as Api.InputPeerUser).accessHash = bigInt(99);
    expect((cache.get(1) as Api.InputPeerUser).accessHash.toString()).toBe("10");
    cache.clear();
    expect(cache.size).toBe(0);
});

test("marked IDs cannot access or delete peers of a different kind", () => {
    const cache = new EntityCache();
    cache.add([channel(7)]);
    expect(cache.has(-7)).toBe(false);
    expect(cache.delete(-7)).toBe(false);
    expect(cache.get(channelMark(7))).toBeInstanceOf(Api.InputPeerChannel);
    expect(cache.delete(channelMark(7))).toBe(true);
    cache.add([chat(7)]);
    expect(cache.has(channelMark(7))).toBe(false);
    expect(cache.get(7)).toBeInstanceOf(Api.InputPeerChat);
});
