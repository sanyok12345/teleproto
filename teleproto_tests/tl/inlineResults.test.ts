import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";
import type { InlineResult } from "../../teleproto/tl/custom/inlineResult";
import { InlineResults } from "../../teleproto/tl/custom/inlineResults";

test("inline results can be filtered and mapped like a list", () => {
    const results = ["a", "b", "c"].map((id) => new Api.BotInlineResult({ id, type: "article", sendMessage: new Api.BotInlineMessageText({ message: id }) }));
    const original = new Api.messages.BotResults({ queryId: bigInt(1), results, cacheTime: 10, users: [] });
    const list = new InlineResults(new TelegramClient(new MemorySession(), 1, "hash", {}), original);
    const id = (result: InlineResult) => (result["result"] as Api.BotInlineResult).id;
    expect([list.length, list.resultsValid(), list.map(id)]).toEqual([3, true, ["a", "b", "c"]]);
    expect(list.filter((result) => id(result) !== "b").map(id)).toEqual(["a", "c"]);
    expect([list.slice(1).map(id), list.concat(list).length]).toEqual([["b", "c"], 6]);
});
