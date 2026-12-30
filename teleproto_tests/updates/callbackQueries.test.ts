import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { CallbackQuery } from "../../teleproto/events";
import { MemorySession } from "../../teleproto/sessions";

const id = (value: number) => bigInt(value);
const connected = () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    return { client, invoke: vi.spyOn(client, "invoke").mockResolvedValue(true as never) };
};
const click = (data: string) => new Api.UpdateBotCallbackQuery({ queryId: id(5), userId: id(7), peer: new Api.PeerUser({ userId: id(7) }), msgId: 3, chatInstance: id(99), data: Buffer.from(data) });

test("a callback query is chosen by chat, chat instance and data", () => {
    const chosen = (chats: number[] | undefined, pattern?: RegExp) => {
        const builder = Object.assign(new CallbackQuery({ chats, pattern }), { resolved: true });
        const event = builder.build(click("buy:5"), undefined)!;
        return [!!builder.filter(event), event.patternMatch?.[1]];
    };
    expect([chosen([7]), chosen([99]), chosen([8])]).toEqual([[true, undefined], [true, undefined], [false, undefined]]);
    expect([chosen(undefined, /^buy:(\d+)/), chosen(undefined, /^sell/)]).toEqual([[true, "5"], [false, undefined]]);
    const game = Object.assign(click(""), { data: null });
    for (const pattern of [/^buy/, /.*/]) {
        const builder = new CallbackQuery({ pattern });
        expect(builder.filter(builder.build(game, undefined)!)).toBeUndefined();
    }
});

test("a callback query is answered once, and inline messages are not edited", async () => {
    const { client, invoke } = connected();
    const event = new CallbackQuery({}).build(click("x"), undefined)!;
    event._setClient(client);
    await event.answer({ message: "Done" });
    await event.answer();
    expect(invoke.mock.calls).toMatchObject([[{ className: "messages.SetBotCallbackAnswer", queryId: id(5), message: "Done", cacheTime: 0 }]]);
    const msgId = new Api.InputBotInlineMessageID({ dcId: 2, id: bigInt(12).shiftLeft(32).plus(34), accessHash: id(1) });
    const inline = new CallbackQuery({}).build(new Api.UpdateInlineBotCallbackQuery({ queryId: id(5), userId: id(7), msgId, chatInstance: id(99) }), undefined)!;
    expect([Number(inline.chatId), inline.messageId]).toEqual([12, 34]);
    await expect(inline.edit({ message: 1, text: "x" })).rejects.toThrow("not supported yet");
    const longId = new Api.InputBotInlineMessageID64({ dcId: 2, ownerId: bigInt(6e9), id: 34, accessHash: id(1) });
    const long = new CallbackQuery({}).build(new Api.UpdateInlineBotCallbackQuery({ queryId: id(5), userId: id(7), msgId: longId, chatInstance: id(99) }), undefined)!;
    expect([Number(long.chatId), long.messageId]).toEqual([6e9, 34]);
});
