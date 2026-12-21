import { test } from "vitest";
import assert from "node:assert/strict";
import { Api } from "../../teleproto/tl";
import { stripText } from "../../teleproto/Helpers";

const ranges = (entities: Api.TypeMessageEntity[]) => entities.map((entity) => [entity.className, entity.offset, entity.length]);

test("stripText keeps every entity inside the trimmed text", () => {
    const nested = [new Api.MessageEntityItalic({ offset: 0, length: 2 }), new Api.MessageEntityBold({ offset: 0, length: 2 })];
    assert.equal(stripText("x ", nested), "x");
    assert.deepEqual(ranges(nested), [["MessageEntityItalic", 0, 1], ["MessageEntityBold", 0, 1]]);

    const shifted = [new Api.MessageEntityBold({ offset: 0, length: 1 }), new Api.MessageEntityItalic({ offset: 1, length: 1 })];
    assert.equal(stripText(" x", shifted), "x");
    assert.deepEqual(ranges(shifted), [["MessageEntityItalic", 0, 1]]);

    const blank = [new Api.MessageEntityBold({ offset: 0, length: 3 })];
    assert.equal(stripText(" \n ", blank), "");
    assert.deepEqual(blank, []);

    assert.equal(stripText("  a b  ", []), "a b");
});
