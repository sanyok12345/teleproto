import { afterEach, expect, test, vi } from "vitest";
import bigInt, { type BigInteger } from "big-integer";
import { Api, errors, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import type { MTProtoSender, RequestState } from "../../teleproto/network";

const hash = { accessHash: bigInt(1) };
const inputUser = (id: number) => new Api.InputPeerUser({ userId: bigInt(id), ...hash });
const user = new Api.PeerUser({ userId: bigInt(9) });
const channel = new Api.PeerChannel({ channelId: bigInt(5) });
const chat = inputUser(9);
const supergroup = new Api.InputPeerChannel({ channelId: bigInt(5), ...hash });
const file = new Api.InputMediaPhoto({ id: new Api.InputPhoto({ id: bigInt(1), ...hash, fileReference: Buffer.alloc(1) }) });

const message = (id: number, peerId: Api.TypePeer = user) => new Api.Message({ id, peerId, date: 1, message: `m${id}`, out: true });
const empty = (id: number, peerId?: Api.TypePeer) => new Api.MessageEmpty({ id, peerId });
const fresh = (sent: Api.TypeMessage, pts = 0, ptsCount = 1) =>
    sent.peerId instanceof Api.PeerChannel
        ? new Api.UpdateNewChannelMessage({ message: sent, pts, ptsCount })
        : new Api.UpdateNewMessage({ message: sent, pts, ptsCount });
const updates = (...list: Api.TypeUpdate[]) => new Api.Updates({ updates: list, users: [], chats: [], date: 1, seq: 0 });

type Distort = (reply: Api.TypeUpdate[], request: any) => unknown;

function telegram(distort: Distort = (reply) => updates(...reply)) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const warn = vi.spyOn(client._log, "warn").mockImplementation(() => {});
    const requests: any[] = [];
    const history: { pts: number; randomId?: BigInteger; id: number; peer: Api.TypePeer }[] = [];
    const server = {
        pts: 100,
        lost: new Set<number>(),
        deleted: new Set<number>(),
        fail: undefined as Error | undefined,
        silent: false,
        partSize: 1000,
        skip: (_index: number) => false,
        store(peer: Api.TypePeer, randomId?: BigInteger) {
            const id = ++server.pts;
            history.push({ pts: id, randomId, id, peer });
            return id;
        },
    };
    const stored = (id: number, peer: Api.TypePeer) => (server.deleted.has(id) ? empty(id, peer) : message(id, peer));

    const difference = (from: number, isChannel: boolean) => {
        const missed = history.filter(({ pts, peer }) => pts > from && peer instanceof Api.PeerChannel === isChannel).slice(0, server.partSize);
        const pts = missed.length === server.partSize ? missed[missed.length - 1].pts : server.pts;
        return {
            pts,
            newMessages: missed.filter(({ id }) => !server.lost.has(id)).map(({ id, peer }) => message(id, peer)),
            otherUpdates: missed.flatMap(({ id, randomId }) => (randomId ? new Api.UpdateMessageID({ id, randomId }) : [])),
            users: [],
            chats: [],
        };
    };
    const answer = (request: any): unknown => {
        const isSend = request.randomId || request.multiMedia;
        if (!isSend && server.fail) throw server.fail;
        if (!isSend && server.silent) return new Promise(() => {});
        if (request instanceof Api.updates.GetDifference) {
            const { pts, ...rest } = difference(request.pts, false);
            const state = new Api.updates.State({ pts, qts: 1, date: 1, seq: 0, unreadCount: 0 });
            if (pts === server.pts) return new Api.updates.Difference({ ...rest, newEncryptedMessages: [], state });
            return new Api.updates.DifferenceSlice({ ...rest, newEncryptedMessages: [], intermediateState: state });
        }
        if (request instanceof Api.updates.GetChannelDifference) {
            const part = difference(request.pts, true);
            return new Api.updates.ChannelDifference({ ...part, final: part.pts === server.pts });
        }
        if (request instanceof Api.messages.GetMessages || request instanceof Api.channels.GetMessages) {
            const peer = request instanceof Api.channels.GetMessages ? channel : user;
            const messages = request.id.map((id: any) => stored(id.id ?? id, peer));
            return new Api.messages.Messages({ messages, topics: [], users: [], chats: [] });
        }
        if (request instanceof Api.users.GetUsers) return [new Api.User({ id: bigInt(1), ...hash, self: true })];
        const randomIds: BigInteger[] = request.multiMedia?.map((media: any) => media.randomId) ?? [request.randomId].flat();
        const peer = (request.peer ?? request.toPeer) instanceof Api.InputPeerChannel ? channel : user;
        const reply = randomIds.flatMap((randomId, index) => {
            if (server.skip(index)) return [];
            const id = server.store(peer, randomId);
            return [new Api.UpdateMessageID({ id, randomId }), fresh(message(id, peer), id)];
        });
        return distort(reply, request);
    };
    client._selfInputPeer = inputUser(1);
    client._sender = {
        addStateToQueue(state: RequestState) {
            requests.push(state.request);
            Promise.resolve(state.request).then(answer).then((value) => state.resolve(value), (error) => state.reject(error));
        },
        cancelRequest: (state: RequestState, reason: unknown) => state.reject(reason),
    } as unknown as MTProtoSender;
    client._connectedDeferred.resolve();
    client.updateManager.start();
    client.updateManager.state = { pts: server.pts, qts: 1, date: 1, seq: 0 };
    const names = () => requests.map(({ className }) => className);
    const knowSupergroup = () => client.updateManager.onUpdates(updates(fresh(message(1, channel), server.pts)));
    return { client, server, requests, names, warn, knowSupergroup };
}

const received = (client: TelegramClient) => {
    const incoming = message(3);
    incoming._finishInit(client, new Map(), chat);
    return incoming;
};
const text = (client: TelegramClient) => client.sendMessage(chat, { message: "a secret" });
const album = (client: TelegramClient) => client.sendFile(chat, { file: [file, file, file] }) as unknown as Promise<Api.Message[]>;
const forward = (client: TelegramClient) => client.forwardMessages(chat, { messages: [1, 2, 3], fromPeer: chat });
const ids = (list: (Api.Message | undefined)[]) => list.map((item) => item?.id);

const single: [string, (client: TelegramClient) => Promise<Api.Message | undefined>][] = [
    ["sendMessage", text],
    ["sendFile", (client) => client.sendFile(chat, { file })],
    ["sendPoll", (client) => client.sendPoll(chat, { question: "Which?", answers: ["a", "b"] })],
    ["Message.reply", (client) => received(client).reply({ message: "hi" })],
    ["Message.copy", (client) => received(client).copy(chat)],
];

const without = (kind: Function): Distort => (reply) => updates(...reply.filter((update) => !(update instanceof kind)));
const spoiled: [string, Distort][] = [
    ["nothing", () => updates()],
    ["only the ID", without(Api.UpdateNewMessage)],
    ["only the message", without(Api.UpdateMessageID)],
    ["updatesTooLong", () => new Api.UpdatesTooLong()],
    ["a single update", (reply) => new Api.UpdateShort({ update: reply[1], date: 1 })],
];

afterEach(() => {
    vi.useRealTimers();
});

test.each(single)("%s returns the message Telegram answers with", async (_, send) => {
    const { client, requests, warn } = telegram();
    const sent = await send(client);
    expect([sent?.id, sent?.message, sent?.inputChat]).toEqual([101, "m101", chat]);
    expect(requests).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
});

test.each(spoiled)("a message is found in the updates when the reply has %s, and is never sent twice", async (_, distort) => {
    for (const [, send] of single) {
        const { client, names, warn } = telegram(distort);
        expect((await send(client))?.id).toBe(101);
        expect(new Set(names().slice(1))).toEqual(new Set(["updates.GetDifference"]));
        expect(warn).toHaveBeenCalledTimes(1);
    }
});

test("a message of a channel is found in the updates of the channel", async () => {
    const { client, names, knowSupergroup } = telegram(() => updates());
    knowSupergroup();
    expect((await client.sendMessage(supergroup, { message: "hi" })).id).toBe(101);
    expect(names()).toEqual(["messages.SendMessage", "updates.GetChannelDifference"]);
});

test("in a channel without a known position a message is found only by its ID", async () => {
    vi.useFakeTimers();
    const named = telegram(without(Api.UpdateNewChannelMessage));
    const sending = named.client.sendMessage(supergroup, { message: "hi" });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await sending).id).toBe(101);
    expect(named.names()).toEqual(["messages.SendMessage", "channels.GetMessages"]);
    const lost = telegram(() => updates());
    const error = await lost.client.sendMessage(supergroup, { message: "hi" }).catch((reason) => reason);
    expect(error).toMatchObject({ errorMessage: "MESSAGE_NOT_CONFIRMED", maybeSent: true, messageId: undefined });
    expect(lost.names()).toEqual(["messages.SendMessage"]);
});

test("an old message with the same ID is not taken for the sent one", async () => {
    vi.useFakeTimers();
    const queuedVideo: Distort = ([named]) => new Api.Updates({ updates: [named], users: [], chats: [], date: 1_000_000, seq: 0 });
    const { client } = telegram(queuedVideo);
    const sending = expect(client.sendFile(supergroup, { file })).rejects.toMatchObject({ maybeSent: true, messageId: 101 });
    await vi.runAllTimersAsync();
    await sending;
});

test("a message the updates only name is fetched by its ID a second later", async () => {
    vi.useFakeTimers();
    for (const peer of [chat, supergroup]) {
        const { client, server, names, knowSupergroup } = telegram(() => updates());
        knowSupergroup();
        server.lost.add(101);
        const sending = client.sendMessage(peer, { message: "hi" });
        await vi.advanceTimersByTimeAsync(999);
        expect(names()).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(1);
        expect((await sending).id).toBe(101);
        expect(names()[2]).toBe(peer === chat ? "messages.GetMessages" : "channels.GetMessages");
    }
});

test("a message deleted before it was returned was not sent", async () => {
    vi.useFakeTimers();
    const { client, server } = telegram(() => updates());
    server.lost.add(101);
    server.deleted.add(101);
    const sending = expect(text(client)).rejects.toMatchObject({ errorMessage: "MESSAGE_NOT_SENT", maybeSent: false, messageId: 101 });
    await vi.runAllTimersAsync();
    await sending;
});

test("an empty message in the reply means the message was not sent", async () => {
    const { client, names, warn } = telegram(() =>
        updates(
            new Api.UpdateReadChannelInbox({ channelId: bigInt(5), maxId: 714, stillUnreadCount: 0, pts: 1126 }),
            fresh(empty(714, channel), 1127, 0)
        )
    );
    const error = await client.sendMessage(supergroup, { message: "a secret" }).catch((reason) => reason);
    expect(error).toBeInstanceOf(errors.MessageNotConfirmedError);
    expect(error).toBeInstanceOf(errors.BadRequestError);
    expect(error).toMatchObject({ code: 400, errorMessage: "MESSAGE_NOT_SENT", maybeSent: false, messageId: 714, cause: undefined });
    expect(names()).toEqual(["messages.SendMessage"]);
    const [line] = warn.mock.calls[0];
    expect(line).toContain("UpdateReadChannelInbox, UpdateNewChannelMessage(MessageEmpty)");
    expect(`${line} ${error.message}`).not.toContain("secret");
    await expect(errors.match(error, { MessageNotConfirmedError: ({ maybeSent }) => maybeSent })).resolves.toBe(false);
});

test("an empty message that is not ours does not decide", async () => {
    for (const distort of [
        ((reply) => updates(reply[0], fresh(empty(77, user)))) as Distort,
        (() => updates(fresh(empty(77, channel)))) as Distort,
    ]) {
        expect((await text(telegram(distort).client)).id).toBe(101);
    }
});

test("a failed search never looks like a failed send", async () => {
    const { client, server, names } = telegram(() => updates());
    server.fail = new errors.FloodWaitError({ request: new Api.updates.GetState(), capture: 3000 });
    const error = await text(client).catch((reason) => reason);
    expect(error).toMatchObject({ name: "MessageNotConfirmedError", maybeSent: true, cause: server.fail });
    expect("seconds" in error).toBe(false);
    expect(names()).toEqual(["messages.SendMessage", "updates.GetDifference"]);
});

test("a search without an answer ends", async () => {
    vi.useFakeTimers();
    const { client, server } = telegram(() => updates());
    server.silent = true;
    const sending = expect(text(client)).rejects.toMatchObject({ maybeSent: true, cause: { name: "TimeoutError" } });
    await vi.advanceTimersByTimeAsync(10_000);
    await sending;
    const named = telegram(() => updates());
    named.server.lost.add(101);
    const fetching = expect(text(named.client)).rejects.toMatchObject({ maybeSent: true, messageId: 101 });
    await vi.advanceTimersByTimeAsync(0);
    named.server.silent = true;
    await vi.advanceTimersByTimeAsync(11_000);
    await fetching;
});

test("a long difference is read to the end", async () => {
    for (const [peer, dialog] of [[chat, user], [supergroup, channel]] as const) {
        const { client, server, names, knowSupergroup } = telegram(() => updates());
        knowSupergroup();
        server.partSize = 4;
        for (let id = 0; id < 9; id++) server.store(dialog);
        const list = await client.sendFile(peer, { file: [file, file, file] });
        expect(ids(list as unknown as Api.Message[])).toEqual([110, 111, 112]);
        expect(names().slice(1)).toEqual(Array(3).fill(peer === chat ? "updates.GetDifference" : "updates.GetChannelDifference"));
    }
});

const failure = (errorCode: number, errorMessage: string) => errors.RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.updates.GetState());

test("a message Telegram accepted before it refused the repeated request is found", async () => {
    vi.useFakeTimers();
    for (const last of [failure(420, "SLOWMODE_WAIT_300"), failure(420, "FLOOD_WAIT_3000"), failure(500, "INTERNAL_ISSUE")]) {
        let attempts = 0;
        const { client, server } = telegram(() => {
            server.skip = () => true;
            throw ++attempts === 1 ? failure(-503, "Timeout") : last;
        });
        const sending = text(client);
        await vi.advanceTimersByTimeAsync(20_000);
        expect((await sending).id).toBe(101);
    }
});

test("a failed send keeps its own error when the message is nowhere", async () => {
    vi.useFakeTimers();
    const last = failure(420, "SLOWMODE_WAIT_300");
    let attempts = 0;
    const { client, server, names } = telegram(() => {
        throw ++attempts === 1 ? failure(-503, "Timeout") : last;
    });
    server.skip = () => true;
    const sending = expect(text(client)).rejects.toBe(last);
    await vi.advanceTimersByTimeAsync(20_000);
    await sending;
    expect(names()).toEqual(["messages.SendMessage", "messages.SendMessage", "updates.GetDifference"]);
});

test("a scheduled message does not hide the chat message with its ID", async () => {
    const { client, server } = telegram((reply) => updates(reply[0], new Api.UpdateNewScheduledMessage({ message: message(102) })));
    server.pts = 101;
    const seen: number[] = [];
    client.updates.on("newMessage", ({ message: { id } }) => void seen.push(id));
    expect((await client.sendMessage(chat, { message: "later", schedule: 2_000_000_000 })).id).toBe(102);
    client.updateManager.onUpdates(updates(fresh(message(102), 101)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([102]);
});

test("a repeated send does not come to the handlers", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let first: Api.TypeUpdate[] = [];
    const { client, server } = telegram((reply) => {
        if (++attempts > 1) return updates(first[0], fresh(message(101), 101, 0));
        first = reply;
        server.skip = () => true;
        throw failure(500, "RANDOM_ID_DUPLICATE");
    });
    const seen: number[] = [];
    client.updates.on("newMessage", ({ message: { id } }) => void seen.push(id));
    const sending = text(client);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await sending).id).toBe(101);
    await vi.advanceTimersByTimeAsync(5000);
    expect(client.updateManager.state?.pts).toBe(101);
    expect(seen).toEqual([]);
});

test("a client that changes the request on its way gets the message of that request", async () => {
    const { client, names, knowSupergroup } = telegram();
    knowSupergroup();
    const invoke = client.invoke.bind(client) as any;
    client.invoke = ((request: any, ...rest: any[]) => {
        if (request instanceof Api.messages.SendMessage) Object.assign(request, { randomId: bigInt(77), peer: supergroup });
        return invoke(request, ...rest);
    }) as any;
    expect((await text(client)).chatId?.toString()).toBe("-1000000000005");
    expect(names()).toHaveLength(1);
});

test("a refused send keeps its own error", async () => {
    const refusal = new errors.ForbiddenError("CHAT_WRITE_FORBIDDEN", new Api.updates.GetState());
    const { client } = telegram(() => {
        throw refusal;
    });
    await expect(text(client)).rejects.toBe(refusal);
});

test("a message found in the updates does not come to the handlers again", async () => {
    const { client, server } = telegram(() => updates());
    const seen: number[] = [];
    client.updates.on("newMessage", ({ message: { id } }) => void seen.push(id));
    expect((await text(client)).id).toBe(101);
    const next = server.store(user);
    client.updateManager.onUpdates(updates(fresh(message(next), next)));
    await client.updateManager.catchUp();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([next]);
});

test.each([["album", album], ["forward", forward]])("an %s keeps the order and leaves gaps for what Telegram skipped", async (_, send) => {
    const complete = telegram((reply) => updates(...reply.reverse()));
    expect(ids(await send(complete.client))).toEqual([101, 102, 103]);
    expect(complete.warn).not.toHaveBeenCalled();
    const partial = telegram();
    partial.server.skip = (index) => index === 1;
    expect(ids(await send(partial.client))).toEqual([101, undefined, 102]);
    expect(partial.names()).toHaveLength(1);
    const oneEmpty = telegram((reply) => updates(...reply.slice(0, 4), reply[4], fresh(empty(103, user))));
    expect(ids(await send(oneEmpty.client))).toEqual([101, 102, undefined]);
});

test.each([["album", album], ["forward", forward]])("an %s without a single message is found or rejected as a whole", async (_, send) => {
    const lost = telegram(() => new Api.UpdatesTooLong());
    expect(ids(await send(lost.client))).toEqual([101, 102, 103]);
    const refused = telegram(() => updates(fresh(empty(101, user))));
    await expect(send(refused.client)).rejects.toMatchObject({ errorMessage: "MESSAGE_NOT_SENT" });
});

test("messages of one chat are forwarded together, at most a hundred at once", async () => {
    const { client, requests } = telegram();
    const from = (id: number, peer: Api.TypePeer) => {
        const source = message(id, peer);
        source._finishInit(client, new Map(), peer === channel ? supergroup : chat);
        return source;
    };
    const mixed = [from(1, user), from(2, user), from(3, channel), from(4, user)];
    expect(ids(await client.forwardMessages(chat, { messages: mixed }))).toEqual([101, 102, 103, 104]);
    expect(requests.map(({ fromPeer, id }) => [fromPeer, id])).toEqual([[chat, [1, 2]], [supergroup, [3]], [chat, [4]]]);
    requests.length = 0;
    const many = Array.from({ length: 150 }, (_, index) => from(index + 1, user));
    expect(await client.forwardMessages(chat, { messages: many })).toHaveLength(150);
    expect(requests.map(({ id }) => id.length)).toEqual([100, 50]);
    expect(await client.forwardMessages(chat, { messages: [] })).toEqual([]);
});

test("a refusal of some forwarded messages does not hide the others", async () => {
    const refusal = new errors.ForbiddenError("CHAT_FORWARDS_RESTRICTED", new Api.updates.GetState());
    let refused = [2];
    const { client, warn } = telegram((reply, request) => {
        if (refused.includes(request.id[0])) throw refusal;
        return updates(...reply);
    });
    const messages = [1, 2, 3].map((id) => {
        const source = message(id, id === 2 ? channel : user);
        source._finishInit(client, new Map(), id === 2 ? supergroup : chat);
        return source;
    });
    expect(ids(await client.forwardMessages(chat, { messages }))).toEqual([101, undefined, 103]);
    expect(warn.mock.calls).toEqual([[expect.stringContaining("1 of 3 messages were not forwarded: ")]]);
    refused = [1, 2, 3];
    await expect(client.forwardMessages(chat, { messages })).rejects.toBe(refusal);
});

test("forwarding stops at a flood wait and refuses a wrong message before it starts", async () => {
    const flood = new errors.FloodWaitError({ request: new Api.updates.GetState(), capture: 3000 });
    const { client, requests } = telegram((reply, request) => {
        if (request.id[0] === 2) throw flood;
        return updates(...reply);
    });
    const messages = [1, 2, 3].map((id) => {
        const source = message(id, id === 2 ? channel : user);
        source._finishInit(client, new Map(), id === 2 ? supergroup : chat);
        return source;
    });
    expect(ids(await client.forwardMessages(chat, { messages }))).toEqual([101, undefined, undefined]);
    expect(requests).toHaveLength(2);
    messages[2]._scheduled = true;
    await expect(client.forwardMessages(chat, { messages })).rejects.toThrow("Message 3 is scheduled");
    expect(requests).toHaveLength(2);
});

test("stars are offered for every message of a request", async () => {
    const { client, requests } = telegram();
    const messages = [1, 2, 3].map((id) => {
        const source = message(id);
        source._finishInit(client, new Map(), chat);
        return source;
    });
    await client.forwardMessages(chat, { messages, allowPaidStars: bigInt(10) });
    await client.forwardMessages(chat, { messages: [1, 2], fromPeer: chat, allowPaidStars: bigInt(20) });
    expect(requests.map(({ allowPaidStars }) => String(allowPaidStars))).toEqual(["30", "20"]);
});

test("a message of another chat is never taken for the sent one", async () => {
    const other = fresh(message(101, channel), 7);
    const ours = telegram((reply) => updates(...reply, other));
    expect((await text(ours.client)).chatId?.toString()).toBe("9");
    const missing = telegram(([named]) => updates(named, other));
    expect((await text(missing.client)).chatId?.toString()).toBe("9");
    expect(missing.names()).toHaveLength(2);
});

test("other contents of the reply do not get in the way", async () => {
    const results = new Api.PollResults({});
    const { client } = telegram((reply) => {
        const extra = [new Api.UpdateMessagePoll({ pollId: bigInt(1), results }), ...reply];
        return new Api.Updates({ updates: extra, users: [new Api.UserEmpty({ id: bigInt(4) })], chats: [], date: 1, seq: 0 });
    });
    expect((await text(client)).id).toBe(101);
});

test("a scheduled message is matched, and is not searched among ordinary ones", async () => {
    const schedule = 2_000_000_000;
    const queued = telegram((reply) => updates(reply[0], new Api.UpdateNewScheduledMessage({ message: message(101) })));
    expect((await queued.client.sendMessage(chat, { message: "later", schedule })).id).toBe(101);
    for (const reply of [() => updates(), (([named]) => updates(named)) as Distort]) {
        const lost = telegram(reply);
        await expect(lost.client.sendMessage(chat, { message: "later", schedule })).rejects.toMatchObject({ maybeSent: true });
        expect(lost.names()).toHaveLength(1);
    }
});

test("a message built from the short answer keeps what its request says", async () => {
    const entities = [new Api.MessageEntityBold({ offset: 0, length: 2 })];
    const { client, requests } = telegram(
        () => new Api.UpdateShortSentMessage({ id: 8, pts: 101, ptsCount: 1, date: 5, out: true, ttlPeriod: 60, entities })
    );
    const options = { silent: true, noforwards: true, invertMedia: true, effect: bigInt(7) };
    const quote = { quoteText: "q", quoteOffset: 2, replyToPeerId: inputUser(4) };
    const sent = await client.sendMessage(chat, { message: "  **hi** ", replyTo: 3, topMsgId: 2, ...quote, ...options });
    expect(sent).toMatchObject({ id: 8, message: "hi", date: 5, out: true, ttlPeriod: 60, entities, inputChat: chat, ...options });
    expect([sent.chatId?.toString(), sent.senderId?.toString()]).toEqual(["9", "1"]);
    expect([sent.isReply, sent.replyToMsgId]).toEqual([true, 3]);
    const { replyToTopId, quoteText, quoteOffset, replyToPeerId } = sent.replyTo as Api.MessageReplyHeader;
    expect([replyToTopId, quoteText, quoteOffset, replyToPeerId?.className]).toEqual([2, "q", 2, "PeerUser"]);

    const story = new Api.InputReplyToStory({ peer: inputUser(4), storyId: 6 });
    expect((await client.sendMessage(chat, { message: "hi", replyTo: story })).replyTo).toMatchObject({ storyId: 6 });
    expect((await client.sendMessage(chat, { message: "hi", sendAs: supergroup })).fromId).toMatchObject({ className: "PeerChannel" });
    expect((await client.sendMessage(chat, { message: "hi" })).replyTo).toBeUndefined();

    const stored = Object.assign(message(3), { message: "  spaced", entities: [new Api.MessageEntityBold({ offset: 2, length: 6 })] });
    expect((await client.sendMessage(chat, { message: stored })).message).toBe("spaced");
    expect(requests.at(-1).message).toBe("spaced");
});

test("a message to oneself names the own chat, and is sent even when the own account cannot be read", async () => {
    const { client, server } = telegram(() => new Api.UpdateShortSentMessage({ id: 8, pts: 101, ptsCount: 1, date: 1, out: true }));
    for (const [fail, ownId] of [[new Error("offline"), undefined], [undefined, "1"]] as const) {
        client._selfInputPeer = undefined;
        server.fail = fail;
        const { id, chatId } = await client.sendMessage("me", { message: "note" });
        expect([id, chatId?.toString()]).toEqual([8, ownId]);
    }
});

test("a reply is matched even when its chat is given by name", () => {
    const { client } = telegram();
    client._selfInputPeer = undefined;
    const reply = updates(new Api.UpdateMessageID({ id: 50, randomId: bigInt(3) }), fresh(message(50)));
    for (const name of ["durov", "me", new Api.InputPeerSelf()]) {
        expect(ids(client._getResponseMessage([bigInt(3)], reply, name))).toEqual([50]);
    }
});

test("edited and service messages are read from their replies", async () => {
    const { client } = telegram();
    const reply = (...list: Api.TypeUpdate[]) => vi.spyOn(client, "invoke").mockResolvedValueOnce(updates(...list) as never);
    const edited = (id: number, peer?: Api.TypePeer) => new Api.UpdateEditMessage({ message: message(id, peer), pts: 1, ptsCount: 1 });
    const service = new Api.MessageService({ id: 11, peerId: user, date: 1, action: new Api.MessageActionPinMessage() });
    const warn = vi.mocked(client._log.warn);
    reply(fresh(message(50)), edited(7, channel), edited(7));
    const { id, chatId } = await client.editMessage(chat, { message: 7, text: "new" });
    expect([id, chatId?.toString()]).toEqual([7, "9"]);
    reply(new Api.UpdateNewScheduledMessage({ message: message(7) }));
    expect((await client.editMessage(chat, { message: 7, text: "new", schedule: 2_000_000_000 })).id).toBe(7);
    reply(fresh(service));
    expect((await client.pinMessage(chat, 7)).id).toBe(11);
    reply();
    expect(await client.pinMessage(chat, 7)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    reply(edited(8));
    expect(await client.editMessage(chat, { message: 7, text: "a secret" })).toBeUndefined();
    expect(warn.mock.calls).toEqual([["messages.EditMessage: the message is not in the reply (UpdateEditMessage)"]]);
});
