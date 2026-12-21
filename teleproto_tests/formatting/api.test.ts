import { test } from "vitest";
import assert from "node:assert/strict";
import bigInt from "big-integer";
import { Api } from "../../teleproto/tl";
import { fromApiEntities, toApiEntities } from "../../teleproto/formatting/api";
import type { TextEntity } from "../../teleproto/formatting/model";
import { NO_DATE_FORMAT } from "../../teleproto/formatting/links/dateFormat";

const ENTITIES: TextEntity[] = [
    { type: "mention", offset: 0, length: 1 },
    { type: "hashtag", offset: 1, length: 1 },
    { type: "botCommand", offset: 2, length: 1 },
    { type: "url", offset: 3, length: 1 },
    { type: "email", offset: 4, length: 1 },
    { type: "bold", offset: 5, length: 1 },
    { type: "italic", offset: 6, length: 1 },
    { type: "code", offset: 7, length: 1 },
    { type: "pre", offset: 8, length: 1, language: "ts" },
    { type: "pre", offset: 9, length: 1, language: "" },
    { type: "textUrl", offset: 10, length: 1, url: "https://t.me/" },
    { type: "mentionName", offset: 11, length: 1, userId: 1099511627775n },
    { type: "phone", offset: 12, length: 1 },
    { type: "cashtag", offset: 13, length: 1 },
    { type: "underline", offset: 14, length: 1 },
    { type: "strike", offset: 15, length: 1 },
    { type: "blockquote", offset: 16, length: 1, collapsed: true },
    { type: "blockquote", offset: 17, length: 1, collapsed: false },
    { type: "bankCard", offset: 18, length: 1 },
    { type: "spoiler", offset: 19, length: 1 },
    { type: "customEmoji", offset: 20, length: 2, documentId: 5368324170671202286n },
    { type: "formattedDate", offset: 22, length: 1, date: 1700000000, format: { ...NO_DATE_FORMAT, longDate: true, dayOfWeek: true } },
    { type: "tonAddress", offset: 23, length: 1 },
];

test("every formatting entity survives a round trip through MTProto entities", () => {
    const api = toApiEntities(ENTITIES);
    assert.equal(api.length, ENTITIES.length);
    assert.deepEqual(fromApiEntities(api), ENTITIES);
});

test("entities without a formatting meaning are dropped", () => {
    assert.deepEqual(toApiEntities([{ type: "mediaTimestamp", offset: 0, length: 4, timestamp: 61 }]), []);
    const unknown = [
        new Api.MessageEntityUnknown({ offset: 0, length: 1 }),
        new Api.MessageEntityDiffInsert({ offset: 0, length: 1 }),
        new Api.MessageEntityDiffDelete({ offset: 0, length: 1 }),
        new Api.MessageEntityDiffReplace({ offset: 0, length: 1, oldText: "x" }),
    ];
    assert.deepEqual(fromApiEntities(unknown), []);
});

test("input mention names keep the user id", () => {
    const input = new Api.InputMessageEntityMentionName({
        offset: 0,
        length: 1,
        userId: new Api.InputUser({ userId: bigInt(42), accessHash: bigInt(7) }),
    });
    assert.deepEqual(fromApiEntities([input]), [{ type: "mentionName", offset: 0, length: 1, userId: 42n }]);
    assert.deepEqual(fromApiEntities([new Api.InputMessageEntityMentionName({ offset: 0, length: 1, userId: new Api.InputUserSelf() })]), []);
});
