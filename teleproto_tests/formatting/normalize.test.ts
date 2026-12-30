import { test } from "vitest";
import assert from "node:assert/strict";
import { normalize } from "../../teleproto/formatting/normalize/normalize";
import { cleanText } from "../../teleproto/formatting/normalize/sanitize";
import { isEmptyString } from "../../teleproto/formatting/normalize/trim";
import { FormattingError } from "../../teleproto/formatting/FormattingError";
import { ENTITY_TYPES, fromEntity, seededRandom, toEntity, type EntityTuple } from "./fixtures";

function run(text: string, entities: EntityTuple[], allowEmpty: boolean, skipNewEntities: boolean, skipBotCommands: boolean, skipTrim: boolean) {
    return normalize(
        { text, entities: entities.map(toEntity) },
        { allowEmpty, allowEmptyString: false, trim: !skipTrim, findEntities: !skipNewEntities, findBotCommands: !skipBotCommands }
    );
}

function check(
    text: string,
    entities: EntityTuple[],
    expectedText: string,
    expectedEntities: EntityTuple[],
    allowEmpty = true,
    skipNewEntities = false,
    skipBotCommands = false,
    skipTrim = true
) {
    const result = run(text, entities, allowEmpty, skipNewEntities, skipBotCommands, skipTrim);
    assert.deepEqual(
        { text: result.text, entities: result.entities.map(fromEntity) },
        { text: expectedText, entities: expectedEntities },
        JSON.stringify({ text, entities, allowEmpty, skipTrim })
    );
}

function checkError(text: string, entities: EntityTuple[], allowEmpty: boolean, skipNewEntities: boolean, skipBotCommands: boolean, skipTrim: boolean) {
    assert.throws(() => run(text, entities, allowEmpty, skipNewEntities, skipBotCommands, skipTrim), FormattingError, JSON.stringify({ text, entities }));
}

test("control characters become spaces and \\r is removed", () => {
    let str = "";
    let fixed = "";
    for (let i = 0; i <= 32; i++) {
        str += String.fromCharCode(i);
        if (i !== 13) fixed += i !== 10 ? " " : "\n";
    }
    check(str, [], "", [], true, true, true, true);
    check(str, [], "", [], true, true, false, true);
    check(str, [], "", [], true, false, true, true);
    check(str, [], "", [], true, false, false, true);
    check(str, [], "", [], true, false, false, false);
    checkError(str, [], false, false, false, false);
    checkError(str, [], false, false, false, true);

    check("  aba\n ", [], "  aba\n ", [], true, true, true, true);
    check("  aba\n ", [], "aba", [], true, true, true, false);
    check("  \n ", [], "", [], true, true, true, true);
    check("  \n ", [], "", [], true, true, true, false);
    checkError("  \n ", [], false, true, true, false);

    str += "a  \r\n  ";
    fixed += "a  \n  ";
    for (let i = 33; i <= 35; i++) {
        check(str, [["Pre", 0, i]], fixed, [["Pre", 0, i - 1]], true, false, false, true);
        check(str, [["Pre", 0, i]], fixed.slice(0, 33), [["Pre", 0, i === 33 ? 32 : 33]], false, false, false, false);
    }
    for (let i = 33; i <= 35; i++) {
        check(str, [["Bold", 0, i]], fixed, [["Bold", 0, i - 1]], true, false, false, true);
        check(str, [["Bold", 0, i]], fixed.slice(0, 33), [["Bold", 0, i === 33 ? 32 : 33]], false, false, false, false);
    }
});

test("entity boundaries can't split a surrogate pair or leave the text", () => {
    const str = "👉 👉  ";
    for (let i = 0; i < 10; i++) {
        const entities: EntityTuple[] = [["Bold", i, 1]];
        if (i !== 2 && i !== 5 && i !== 6) {
            checkError(str, entities, true, true, true, true);
            checkError(str, entities, false, false, false, false);
        } else {
            check(str, entities, str, [["Bold", i, 1]], true, true, true, true);
            check(str, entities, str.slice(0, str.length - 2), i === 2 ? [["Bold", i, 1]] : [], false, false, false, false);
        }
    }
});

test("found entities are added to the text", () => {
    const str = "  /test @abaca #ORD $ABC  telegram.org ";
    for (const skipTrim of [false, true]) {
        const shift = skipTrim ? 2 : 0;
        const expected = skipTrim ? str : str.slice(2, str.length - 1);
        for (const skipNewEntities of [false, true]) {
            for (const skipBotCommands of [false, true]) {
                const entities: EntityTuple[] = [];
                if (!skipNewEntities) {
                    if (!skipBotCommands) entities.push(["BotCommand", shift, 5]);
                    entities.push(["Mention", shift + 6, 6], ["Hashtag", shift + 13, 4], ["Cashtag", shift + 18, 4], ["Url", shift + 24, 12]);
                }
                check(str, [], expected, entities, true, skipNewEntities, skipBotCommands, skipTrim);
                check(str, [], expected, entities, false, skipNewEntities, skipBotCommands, skipTrim);
            }
        }
    }
});

test("removed \\r shifts and shortens entities", () => {
    const str = "aba \r\n caba ";
    for (let length = 1; length <= 3; length++) {
        for (let offset = 0; offset + length <= str.length; offset++) {
            for (const type of ["Bold", "Url", "TextUrl", "MentionName"]) {
                for (const skipTrim of [false, true]) {
                    const fixedStr = skipTrim ? "aba \n caba " : "aba \n caba";
                    let fixedLength = offset <= 4 && offset + length >= 5 ? length - 1 : length;
                    const fixedOffset = offset >= 5 ? offset - 1 : offset;
                    while (fixedOffset + fixedLength > fixedStr.length) fixedLength--;
                    const argument = type === "TextUrl" ? ["t.me"] : type === "MentionName" ? ["1"] : [];
                    const fixed: EntityTuple[] = fixedLength > 0 ? [[type, fixedOffset, fixedLength, ...argument]] : [];
                    check(str, [[type, offset, length, ...argument]], fixedStr, fixed, true, false, false, skipTrim);
                }
            }
        }
    }
});

test("entity offsets and lengths are validated", () => {
    const str = "aba caba";
    for (let length = -10; length <= 10; length++) {
        for (let offset = -10; offset <= 10; offset++) {
            const entities: EntityTuple[] = [["Bold", offset, length]];
            if (length < 0 || offset < 0 || (length > 0 && length + offset > str.length)) {
                checkError(str, entities, true, false, false, false);
                checkError(str, entities, false, false, false, true);
                continue;
            }
            const fixed: EntityTuple[] = length > 0 ? [["Bold", offset, length]] : [];
            check(str, entities, str, fixed, true, false, false, false);
            check(str, entities, str, fixed, false, false, false, true);
        }
    }
});

test("intersecting text URLs keep the first one", () => {
    const str = "abadcaba";
    for (let length = 1; length <= 7; length++) {
        for (let offset = 0; offset <= 8 - length; offset++) {
            for (let length2 = 1; length2 <= 7; length2++) {
                for (let offset2 = 0; offset2 <= 8 - length2; offset2++) {
                    if (offset === offset2) continue;
                    const entities: EntityTuple[] = [
                        ["TextUrl", offset, length, "t.me"],
                        ["TextUrl", offset2, length2, "t.me"],
                        ["TextUrl", offset2 + length2, 1],
                    ];
                    const fixed = entities.slice(0, 2).sort((a, b) => a[1] - b[1] || b[2] - a[2]);
                    if (fixed[0][1] + fixed[0][2] > fixed[1][1]) fixed.pop();
                    check(str, entities, str, fixed, false, false, false, false);
                }
            }
        }
    }
});

test("trimming cuts entities at both ends", () => {
    for (const str of [" \n ➡️ ➡️ ➡️ ➡️  \n ", "\n\n\nab cd ef gh        "]) {
        const entities: EntityTuple[] = [];
        const fixed: EntityTuple[] = [];
        for (let i = 0; i < 10; i++) {
            if ((i + 1) * 3 + 2 <= str.length) entities.push(["Bold", (i + 1) * 3, 2]);
            if ((i + 2) * 3 <= str.length) entities.push(["Italic", (i + 1) * 3 + 2, 1]);
            if (i < 4) fixed.push(["Bold", i * 3, 2]);
            if (i < 3) fixed.push(["Italic", i * 3 + 2, 1]);
        }
        check(str, entities, str.slice(3, 14), fixed, false, false, false, false);
    }
});

test("whitespace-only entities disappear with the whitespace", () => {
    for (const text of ["\t", "\r", "\n", "\t ", "\r ", "\n "]) {
        for (const type of ["Bold", "TextUrl"]) {
            check(text, [[type, 0, 1, "http://telegram.org/"]], "", [], true, false, false, true);
        }
    }
    check("\r ", [["Bold", 0, 2], ["Underline", 0, 1]], "", [], true, false, false, true);
    check("a \r", [["Bold", 0, 3], ["Underline", 2, 1]], "a ", [["Bold", 0, 2]], true, false, false, true);
    check("a \r ", [["Bold", 0, 4], ["Underline", 2, 1]], "a  ", [["Bold", 0, 3]], true, false, false, true);
    check("a \r b", [["Bold", 0, 5], ["Underline", 2, 1]], "a  b", [["Bold", 0, 4]], true, false, false, true);
});

test("splittable entities are merged and split", () => {
    check(
        "a\rbc\r",
        [["Italic", 0, 1], ["Bold", 0, 2], ["Italic", 3, 2], ["Bold", 3, 1]],
        "abc",
        [["Bold", 0, 1], ["Italic", 0, 1], ["Bold", 2, 1], ["Italic", 2, 1]]
    );
    check("a ", [["Italic", 0, 2], ["Bold", 0, 1]], "a", [["Bold", 0, 1], ["Italic", 0, 1]], false, false, false, false);
    check("abc", [["Italic", 1, 1], ["Italic", 0, 1]], "abc", [["Italic", 0, 2]]);
    check("abc", [["Italic", 1, 1], ["Italic", 1, 1]], "abc", [["Italic", 1, 1]]);
    check("abc", [["Italic", 0, 2], ["Italic", 1, 2]], "abc", [["Italic", 0, 3]]);
    check("abc", [["Italic", 0, 2], ["Italic", 2, 1]], "abc", [["Italic", 0, 3]]);
    check("abc", [["Italic", 0, 1], ["Italic", 2, 1]], "abc", [["Italic", 0, 1], ["Italic", 2, 1]]);
    check("abc", [["Italic", 0, 2], ["Bold", 1, 2]], "abc", [["Italic", 0, 1], ["Bold", 1, 2], ["Italic", 1, 1]]);
    check("abc", [["Italic", 0, 2], ["Bold", 2, 1]], "abc", [["Italic", 0, 2], ["Bold", 2, 1]]);
    check("abc", [["Italic", 0, 1], ["Bold", 2, 1]], "abc", [["Italic", 0, 1], ["Bold", 2, 1]]);
});

test("found mentions split an italic entity", () => {
    check("@tests @tests", [["Italic", 0, 13]], "@tests @tests", [
        ["Mention", 0, 6],
        ["Italic", 0, 6],
        ["Italic", 6, 1],
        ["Mention", 7, 6],
        ["Italic", 7, 6],
    ]);
});

test("overlapping underline, strikethrough and spoiler", () => {
    check("ab", [["Underline", 0, 2], ["Strikethrough", 1, 1]], "ab", [["Underline", 0, 1], ["Underline", 1, 1], ["Strikethrough", 1, 1]]);
    check(
        "ab",
        [["Underline", 0, 1], ["Underline", 1, 1], ["Strikethrough", 1, 1]],
        "ab",
        [["Underline", 0, 1], ["Underline", 1, 1], ["Strikethrough", 1, 1]]
    );
    check("ab", [["Strikethrough", 0, 2], ["Underline", 1, 1]], "ab", [["Strikethrough", 0, 1], ["Underline", 1, 1], ["Strikethrough", 1, 1]]);
    check(
        "ab",
        [["Strikethrough", 0, 1], ["Strikethrough", 1, 1], ["Underline", 1, 1]],
        "ab",
        [["Strikethrough", 0, 1], ["Underline", 1, 1], ["Strikethrough", 1, 1]]
    );
    check("ab", [["Underline", 0, 2], ["Spoiler", 0, 1]], "ab", [["Underline", 0, 2], ["Spoiler", 0, 1]]);
    check("ab", [["Underline", 0, 1], ["Underline", 1, 1], ["Spoiler", 0, 1]], "ab", [["Underline", 0, 2], ["Spoiler", 0, 1]]);
    check("a\rb", [["Bold", 0, 1], ["Italic", 0, 1], ["Bold", 2, 1], ["Italic", 2, 1]], "ab", [["Bold", 0, 2], ["Italic", 0, 2]]);
    check(
        "a\nb",
        [["Bold", 0, 1], ["Italic", 0, 1], ["Bold", 2, 1], ["Italic", 2, 1]],
        "a\nb",
        [["Bold", 0, 1], ["Italic", 0, 1], ["Bold", 2, 1], ["Italic", 2, 1]]
    );
});

test("pre contains nothing and can be nested only in a blockquote", () => {
    check("a", [["Pre", 0, 1], ["Spoiler", 0, 1]], "a", [["Pre", 0, 1]]);
    check("a", [["Spoiler", 0, 1], ["Pre", 0, 1]], "a", [["Pre", 0, 1]]);
    check("abc", [["Pre", 0, 3], ["Strikethrough", 1, 1]], "abc", [["Pre", 0, 3]]);
    check("abc", [["Pre", 1, 1], ["Strikethrough", 0, 3]], "abc", [["Strikethrough", 0, 1], ["Pre", 1, 1], ["Strikethrough", 2, 1]]);
    check("abc", [["Pre", 1, 1], ["Strikethrough", 1, 2]], "abc", [["Pre", 1, 1], ["Strikethrough", 2, 1]]);
    check("abc", [["Pre", 1, 1], ["Strikethrough", 0, 2]], "abc", [["Strikethrough", 0, 1], ["Pre", 1, 1]]);
    check("abc", [["Pre", 0, 3], ["BlockQuote", 1, 1]], "abc", [["BlockQuote", 1, 1]]);
    check("abc", [["BlockQuote", 0, 3], ["Pre", 1, 1]], "abc", [["BlockQuote", 0, 3], ["Pre", 1, 1]]);
});

test("found URLs respect user entities", () => {
    check("example.com", [], "example.com", [["Url", 0, 11]]);
    check("example.com", [["Pre", 0, 3]], "example.com", [["Pre", 0, 3]]);
    check("example.com", [["BlockQuote", 0, 3]], "example.com", [["BlockQuote", 0, 3]]);
    check("example.com", [["BlockQuote", 0, 11]], "example.com", [["BlockQuote", 0, 11], ["Url", 0, 11]]);
    check("example.com", [["Italic", 0, 11]], "example.com", [["Url", 0, 11], ["Italic", 0, 11]]);
    check("example.com", [["Italic", 0, 3]], "example.com", [["Url", 0, 11], ["Italic", 0, 3]]);
    check("example.com a", [["Italic", 0, 13]], "example.com a", [["Url", 0, 11], ["Italic", 0, 11], ["Italic", 11, 2]]);
    check("a example.com", [["Italic", 0, 13]], "a example.com", [["Italic", 0, 2], ["Url", 2, 11], ["Italic", 2, 11]]);
});

test("randomized entities keep nesting invariants", () => {
    const random = seededRandom(1158);
    const splittableMask = (1 << 5) | (1 << 6) | (1 << 14) | (1 << 15) | (1 << 19);
    const preMask = (1 << 7) | (1 << 8) | (1 << 9);
    const bit = (entity: EntityTuple) => ENTITY_TYPES.indexOf(entity[0] as (typeof ENTITY_TYPES)[number]);
    const typeMask = (length: number, entities: EntityTuple[]) => {
        const result = new Array<number>(length).fill(0);
        for (const entity of entities) {
            for (let pos = 0; pos < entity[2]; pos++) result[entity[1] + pos] |= 1 << bit(entity);
        }
        return result;
    };
    for (let n = 0; n < 100000; n++) {
        const isUrl = random(0, 1) === 1;
        let urlOffset = 0;
        let urlEnd = 0;
        let str: string;
        if (isUrl) {
            str = "a".repeat(random(1, 5)) + ":example.com:" + "a".repeat(random(1, 5));
            urlOffset = str.indexOf("e");
            urlEnd = urlOffset + 11;
        } else {
            str = "a".repeat(random(1, 20));
        }
        const entities: EntityTuple[] = Array.from({ length: random(1, 20) }, () => {
            const type = ENTITY_TYPES[random(4, ENTITY_TYPES.length - 1)];
            const offset = random(0, str.length - 1);
            let maxLength = str.length - offset;
            if (n & 1 && maxLength > 4) maxLength = 4;
            return [type, offset, random(0, maxLength)];
        });
        const oldMask = typeMask(str.length, entities);
        const result = normalize(
            { text: str, entities: entities.map(toEntity) },
            { allowEmpty: false, allowEmptyString: false, trim: true, findEntities: true, findBotCommands: false }
        );
        const fixed = result.entities.map(fromEntity);
        const newMask = typeMask(str.length, fixed);
        for (let pos = 0; pos < str.length; pos++) {
            if (newMask[pos] & preMask) assert.equal(newMask[pos] & splittableMask, 0);
            else assert.equal(oldMask[pos] & splittableMask, newMask[pos] & splittableMask);
        }
        let keepUrl = isUrl;
        const isUrlEntity = (entity: EntityTuple) => entity[0] === "Url" && entity[1] === urlOffset && entity[2] === urlEnd - urlOffset;
        for (const entity of fixed) {
            if (isUrlEntity(entity)) continue;
            const offset = entity[1];
            const end = offset + entity[2];
            if (keepUrl && ((1 << bit(entity)) & splittableMask) === 0 && !(end <= urlOffset || urlEnd <= offset)) {
                keepUrl = (entity[0] === "BlockQuote" || entity[0] === "ExpandableBlockQuote") && offset <= urlOffset && urlEnd <= end;
            }
        }
        assert.equal(fixed.filter(isUrlEntity).length === 1, keepUrl);
        for (let i = 0; i < fixed.length; i++) {
            const mask = 1 << bit(fixed[i]);
            for (let j = i + 1; j < fixed.length; j++) {
                assert.ok(fixed[j][1] > fixed[i][1] || (fixed[j][1] === fixed[i][1] && fixed[j][2] <= fixed[i][2]));
                assert.ok(fixed[j][1] >= fixed[i][1] + fixed[i][2] || fixed[j][1] + fixed[j][2] <= fixed[i][1] + fixed[i][2]);
                if (fixed[j][1] < fixed[i][1] + fixed[i][2]) {
                    assert.notEqual(fixed[j][0], fixed[i][0]);
                    assert.equal(mask & preMask, 0);
                    if ((mask & splittableMask) === 0 && fixed[i][0] !== "BlockQuote" && fixed[i][0] !== "ExpandableBlockQuote") {
                        assert.notEqual((1 << bit(fixed[j])) & splittableMask, 0);
                    }
                }
            }
        }
    }
}, 120000);

test("runs of direction marks keep only the last one", () => {
    check(
        "\u200f\u200f  \u200e\u200e\u200e\u200c \u200f\u200e \u200f a",
        [],
        "\u200c\u200f  \u200c\u200c\u200e\u200c \u200c\u200e \u200f a",
        []
    );
    checkError("\u200f\u200f  \u200e\u200e\u200e\u200c \u200f\u200e \u200f", [], false, false, false, true);
    check("\u200f\u200f  \u200e\u200e\u200e\u200c \u200f\u200e \u200f", [], "", []);
});

test("a long text ends at the same character with and without removed ones", () => {
    const ends = [["x", 34_996], ["ж", 17_498], ["字", 11_666], ["👍", 8_749]] as const;
    for (const [char, count] of ends) {
        assert.equal(cleanText(char.repeat(36_000)), char.repeat(count));
        assert.equal(cleanText(`${char}\r`.repeat(36_000)), char.repeat(count));
    }
});

test("a string without a visible character is empty unless a control character stands between others", () => {
    for (const text of ["", " \n", "\u200b\u200d\ufeff", "\t\u2800\u3000 ", "\u{e0041}"]) assert.equal(isEmptyString(text), true, JSON.stringify(text));
    for (const text of ["x", " x", "\u200b.", "👍", "\u200b\t\u200b"]) assert.equal(isEmptyString(text), false, JSON.stringify(text));
});
