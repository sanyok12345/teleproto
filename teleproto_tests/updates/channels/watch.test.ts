import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../../teleproto";
import { MemorySession } from "../../../teleproto/sessions";

afterEach(() => void vi.useRealTimers());

const refusal = (errorMessage: string) => Object.assign(new Error(errorMessage), { errorMessage });
const channel = (id: number) => new Api.InputPeerChannel({ channelId: bigInt(id), accessHash: bigInt(1) });

function watching() {
    vi.useFakeTimers();
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const asked: string[] = [];
    const subscribed: string[] = [];
    const reported: string[] = [];
    let alive: string[] = [];
    const answers = new Map<string, (Error | Api.TypeInputPeer)[]>();
    vi.spyOn(client, "getInputEntity").mockImplementation(async (chat) => {
        asked.push(String(chat));
        const queue = answers.get(String(chat))!;
        const answer = queue.length > 1 ? queue.shift()! : queue[0];
        if (answer instanceof Error) throw answer;
        return answer;
    });
    vi.spyOn(client.updateManager, "isRunning", "get").mockReturnValue(true);
    vi.spyOn(client.updateManager, "watchedChannelIds").mockImplementation(() => alive);
    vi.spyOn(client.updateManager, "watchChannel").mockImplementation(async (channelId, _input, signal, options) => {
        subscribed.push(`${channelId}/${options?.backfill}`);
        alive.push(channelId);
        signal?.addEventListener("abort", () => (alive = alive.filter((id) => id !== channelId)));
    });
    client.updates.catch((error) => void reported.push(error.message));
    client._connectedDeferred.resolve();
    return { client, asked, subscribed, reported, answers, aliveNow: () => alive };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

test("a watch subscribes to every channel once and leaves other chats alone", async () => {
    const { client, subscribed, answers, aliveNow } = watching();
    answers.set("news", [channel(1)]).set("same", [channel(1)]).set("other", [channel(2)]).set("person", [new Api.InputPeerSelf()]);
    const stop = client.updates.watch(["news", "same", "other", "person"], undefined, { backfill: 5 });
    await settle();
    expect([subscribed, aliveNow()]).toEqual([["1/5", "2/5"], ["1", "2"]]);
    stop();
    stop();
    expect([aliveNow(), vi.getTimerCount()]).toEqual([[], 0]);
});

test("a chat that cannot be found now is looked up again with growing pauses, a wrong one is not", async () => {
    const { client, asked, subscribed, reported, answers } = watching();
    answers.set("later", [refusal("TIMEOUT"), refusal("TIMEOUT"), refusal("TIMEOUT"), channel(1)]);
    client.updates.watch("later");
    for (const [ms, times] of [[0, 1], [999, 1], [1, 2], [1999, 2], [1, 3], [4000, 4], [60_000, 4]]) {
        await vi.advanceTimersByTimeAsync(ms);
        expect(asked).toHaveLength(times);
    }
    expect([subscribed, reported]).toEqual([["1/0"], ["TIMEOUT", "TIMEOUT", "TIMEOUT"]]);
    answers.set("wrong", [refusal("USERNAME_NOT_OCCUPIED")]).set("nonsense", [new TypeError("no chat")]);
    client.updates.watch(["wrong", "nonsense"]);
    await vi.advanceTimersByTimeAsync(100_000);
    expect([asked.slice(4), reported.slice(3)]).toEqual([["wrong", "nonsense"], ["USERNAME_NOT_OCCUPIED", "no chat"]]);
});

test("a watch is set up again after a pause, but only for the channels that are gone", async () => {
    const { client, asked, subscribed, answers } = watching();
    answers.set("news", [channel(1)]).set("other", [channel(2)]);
    client.updates.watch(["news", "other"]);
    await settle();
    client.updates._resume();
    await settle();
    expect(asked).toHaveLength(2);
    client.updates._pause();
    client.updates._resume();
    await settle();
    expect([asked.length, subscribed]).toEqual([4, ["1/0", "2/0", "1/0", "2/0"]]);
});

test("a watch that is stopped while it looks for its chats does not subscribe", async () => {
    const { client, asked, subscribed, answers } = watching();
    answers.set("news", [channel(1)]).set("other", [channel(2)]);
    client.updates.watch(["news", "other"])();
    await vi.advanceTimersByTimeAsync(100_000);
    expect([asked, subscribed]).toEqual([[], []]);
});

test("a watch waits while the login is refused", async () => {
    const { client, asked, reported, answers } = watching();
    answers.set("news", [refusal("AUTH_KEY_UNREGISTERED"), channel(1)]);
    client.updates.watch("news");
    await vi.advanceTimersByTimeAsync(100_000);
    expect([asked.length, reported, client.updates.authorizationError?.message]).toEqual([1, [], "AUTH_KEY_UNREGISTERED"]);
    vi.spyOn(client.updateManager, "catchUp").mockResolvedValue();
    client.updates._resumeAuthorization();
    await settle();
    expect(asked).toHaveLength(2);
});
