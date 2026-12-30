import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { InlineQuery } from "../../teleproto/events";
import { MemorySession } from "../../teleproto/sessions";

const id = (value: number) => bigInt(value);
const connected = () => {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    return { client, invoke: vi.spyOn(client, "invoke").mockResolvedValue(true as never) };
};
const query = (text: string) => new Api.UpdateBotInlineQuery({ queryId: id(5), userId: id(7), query: text, offset: "" });

test("an inline query is chosen by user and text and answered once", async () => {
    const chosen = (text: string, users: string[] | undefined, params = {}) => {
        const builder = Object.assign(new InlineQuery(params), { _users: users });
        const event = builder.build(query(text))!;
        return builder.filter(event) && event.patternMatch?.[1];
    };
    expect([chosen("find cats", ["7"], { pattern: /find (.+)/ }), chosen("cats", ["7"], { pattern: "find (.+)" })]).toEqual(["cats", undefined]);
    expect([new InlineQuery({ blacklistUsers: true }), new InlineQuery({})].map((builder) => !!Object.assign(builder, { _users: ["7"] }).filter(builder.build(query("a"))!))).toEqual([false, true]);
    const { client, invoke } = connected();
    const event = new InlineQuery({}).build(query("a"))!;
    event._client = client;
    await expect(event.answer(new Array(51))).rejects.toThrow("Cannot send more than 50 inline results");
    expect([await event.answer([], { switchPm: { text: "Start", startParam: "x" } }), await event.answer()]).toEqual([true, false]);
    expect(invoke.mock.calls).toMatchObject([[{ className: "messages.SetInlineBotResults", queryId: id(5), switchPm: { text: "Start", startParam: "x" } }]]);
});
