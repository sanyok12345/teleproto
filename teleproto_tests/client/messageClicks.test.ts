import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const user = new Api.User({ id: bigInt(9), accessHash: bigInt(1) });
const textOf = (text: string) => new Api.TextWithEntities({ text, entities: [] });
const rows = [["Yes", "No"], ["Yes", "5"]].map((texts, row) => new Api.KeyboardInlineButtonRow({
    buttons: texts.map((text, column) => new Api.KeyboardInlineButton({ text, type: new Api.InlineButtonTypeCallback({ data: Buffer.from(`${row}${column}`) }) })),
}));
const answers = ["A", "B", "C"].map((text) => new Api.PollAnswer({ text: textOf(text), option: Buffer.from(text) }));
const poll = new Api.Poll({ id: bigInt(1), question: textOf("?"), answers, hash: bigInt(0) });

function received(fields: object) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    const invoke = vi.spyOn(client, "invoke").mockResolvedValue(undefined as never);
    const message = new Api.Message({ id: 7, peerId: new Api.PeerUser({ userId: user.id }), date: 1, message: "", ...fields });
    message._finishInit(client, new Map([["9", user]]));
    return { message, requests: () => invoke.mock.calls.map(([request]) => request as any) };
}

test.each<[Parameters<Api.Message["click"]>[0], string | undefined]>([
    [{}, "00"],
    [{ i: 2 }, "10"],
    [{ i: [3] }, "11"],
    [{ i: 1, j: 1 }, "11"],
    [{ text: "Yes" }, "00"],
    [{ text: "No", i: 3 }, "01"],
    [{ text: (text: string) => text === "5" }, "11"],
    [{ filter: ({ data }: any) => data.equals(Buffer.from("10")) }, "10"],
    [{ data: Buffer.from("own") }, "own"],
    [{ i: 9 }, undefined],
    [{ text: "Maybe" }, undefined],
])("click(%o) presses %s", async (choice, data) => {
    const { message, requests } = received({ replyMarkup: new Api.ReplyInlineMarkup({ rows }) });
    await message.click(choice);
    expect(requests().map((request) => String(request.data))).toEqual(data === undefined ? [] : [data]);
});

test.each<[Parameters<Api.Message["click"]>[0], string[]]>([
    [{ i: 1 }, ["B"]],
    [{ i: [1, 2] }, ["B", "C"]],
    [{ text: "C" }, ["C"]],
    [{ text: ({ text }: Api.TextWithEntities) => text > "A" }, ["B"]],
    [{ filter: ({ text }: any) => text.text === "C" }, ["C"]],
    [{ text: "D" }, []],
    [{}, []],
])("click(%o) votes for %o", async (choice, options) => {
    const { message, requests } = received({ media: new Api.MessageMediaPoll({ poll, results: new Api.PollResults({}) }) });
    await message.click(choice);
    expect(requests().map((request) => [request.className, request.msgId, request.options.map(String)])).toEqual([["messages.SendVote", 7, options]]);
});

test("a message without buttons is not clicked", async () => {
    const { message, requests } = received({});
    await message.click({ i: 0 });
    expect([requests(), message.buttonCount, message.buttons]).toEqual([[], 0, undefined]);
});

test("the bot of inline mode buttons is asked for only if it is not known", async () => {
    const button = new Api.KeyboardInlineButton({ text: "Go", type: new Api.InlineButtonTypeSwitchInline({ query: "" }) });
    const { message } = received({ viaBotId: bigInt(50), replyMarkup: new Api.ReplyInlineMarkup({ rows: [new Api.KeyboardInlineButtonRow({ buttons: [button] })] }) });
    const ask = vi.spyOn(message.client!, "getInputEntity").mockResolvedValue(new Api.InputPeerUser({ userId: bigInt(50), accessHash: bigInt(2) }));
    vi.spyOn(message.client!, "getMessages").mockResolvedValue([] as any);
    expect([message.buttonCount, message.buttons]).toEqual([1, undefined]);
    expect((await message.getButtons())?.map((row) => row.map(({ text }) => text))).toEqual([["Go"]]);
    expect(ask.mock.calls).toEqual([[bigInt(50)]]);
    expect(message.buttons).toHaveLength(1);
});
