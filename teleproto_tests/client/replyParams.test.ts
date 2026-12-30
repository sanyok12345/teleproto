import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CallbackQuery } from "../../teleproto/events";
import { MemorySession } from "../../teleproto/sessions";

test("the parameters of a reply can be used again in another chat", async () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "invoke").mockResolvedValue(true as never);
    client._entityCache.add([8, 9].map((id) => new Api.User({ id: bigInt(id), accessHash: bigInt(1) })));
    const send = vi.spyOn(client, "sendMessage").mockResolvedValue(undefined as any);
    const [first, second] = [8, 9].map((user, id) => new Api.Message({ id: id + 1, peerId: new Api.PeerUser({ userId: bigInt(user) }), date: 1, message: "" }));
    for (const message of [first, second]) message._finishInit(client, new Map());
    const params = Object.freeze({ message: "hi" });
    await first.reply(params);
    await second.respond(params);
    const click = new Api.UpdateBotCallbackQuery({ queryId: bigInt(5), userId: bigInt(8), peer: first.peerId, msgId: 3, chatInstance: bigInt(6) });
    const event = new CallbackQuery({}).build(click, undefined)!;
    event._setClient(client);
    await event.reply(params);
    expect(send.mock.calls.map(([, sent]) => sent)).toEqual([{ message: "hi", replyTo: 1 }, { message: "hi" }, { message: "hi", replyTo: 3 }]);
});
