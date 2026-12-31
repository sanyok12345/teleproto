import { describe, test } from "vitest";
import assert from "node:assert/strict";
import { getMarkdown, parseMarkdown } from "../../teleproto/formatting/markdown";
import { markdown } from "../../teleproto/formatting/markdown";
import { normalize } from "../../teleproto/formatting/normalize/normalize";
import type { FormattedText } from "../../teleproto/formatting/model";
import { fixtures, fromEntity, seededRandom, toEntity, type EntityTuple } from "./fixtures";

type ParseCase = { line: number; markdown: string; entities?: EntityTuple[]; text: string; resultEntities: EntityTuple[]; fix?: boolean };
type RenderCase = { line: number; text: string; entities: EntityTuple[]; markdown: string; markdownEntities: EntityTuple[] };

const FIX = { allowEmpty: true, allowEmptyString: true, trim: false } as const;
const STRICT = { strict: true } as const;

function plain(formatted: FormattedText) {
    return { text: formatted.text, entities: formatted.entities.map(fromEntity) };
}

describe("parse_markdown_v3", () => {
    for (const c of fixtures.parseMarkdownV3 as ParseCase[]) {
        test(`#${c.line} ${JSON.stringify(c.markdown)}${c.entities ? " with entities" : ""}${c.fix ? " fixed" : ""}`, () => {
            let parsed = parseMarkdown({ text: c.markdown, entities: (c.entities ?? []).map(toEntity) }, STRICT);
            if (c.fix) parsed = normalize(parsed, FIX);
            assert.deepEqual(plain(parsed), { text: c.text, entities: c.resultEntities });
            if (c.fix) {
                const rendered = getMarkdown(parsed);
                const reparsed = parseMarkdown(rendered, STRICT);
                assert.ok(
                    JSON.stringify(plain(rendered)) === JSON.stringify(plain(parsed)) ||
                        JSON.stringify(plain(reparsed)) === JSON.stringify(plain(parsed))
                );
            }
        });
    }

    test("#2022 randomized text stays stable under parsing and rendering", () => {
        const random = seededRandom(3);
        const parts = ["a", " #test__a", "__", "**", "~~", "||", "[", "](t.me)", "`", "t.me"];
        const types = ["Bold", "Italic", "Underline", "Strikethrough", "Spoiler", "Code", "Pre", "PreCode", "TextUrl", "MentionName", "Cashtag", "BlockQuote"];
        for (let n = 0; n < 1000; n++) {
            let str = "";
            for (let i = random(1, 200); i > 0; i--) str += parts[random(0, parts.length - 1)];
            const entities = Array.from({ length: random(1, 20) }, () => {
                const offset = random(0, str.length - 1);
                let maxLength = str.length - offset;
                if (n & 1 && maxLength > 4) maxLength = 4;
                return toEntity([types[random(0, types.length - 1)], offset, random(0, maxLength)]);
            });
            let text = normalize({ text: str, entities }, FIX);
            for (;;) {
                const parsed = normalize(parseMarkdown(text, STRICT), FIX);
                if (JSON.stringify(plain(parsed)) === JSON.stringify(plain(text))) break;
                text = parsed;
            }
            assert.deepEqual(plain(parseMarkdown(text, STRICT)), plain(text));
            const rendered = getMarkdown(text);
            assert.ok(
                JSON.stringify(plain(rendered)) === JSON.stringify(plain(text)) ||
                    JSON.stringify(plain(parseMarkdown(rendered, STRICT))) === JSON.stringify(plain(text)),
                JSON.stringify(plain(text))
            );
        }
    });
});

describe("get_markdown_v3", () => {
    for (const c of fixtures.getMarkdownV3 as RenderCase[]) {
        test(`#${c.line} ${JSON.stringify(c.text)}`, () => {
            const rendered = getMarkdown({ text: c.text, entities: c.entities.map(toEntity) });
            assert.deepEqual(plain(rendered), { text: c.markdown, entities: c.markdownEntities });
        });
    }
});

describe("markdown syntax", () => {
    test("parses what people type in Telegram", () => {
        const parsed = markdown.parse("**bold** __italic__ ~~strike~~ ||spoiler|| `code` [link](t.me) ```js\nlet a\n```");
        assert.deepEqual(plain(parsed), {
            text: "bold italic strike spoiler code link let a",
            entities: [
                ["Bold", 0, 4],
                ["Italic", 5, 6],
                ["Strikethrough", 12, 6],
                ["Spoiler", 19, 7],
                ["Code", 27, 4],
                ["TextUrl", 32, 4, "http://t.me/"],
                ["PreCode", 37, 5, "js"],
            ],
        });
    });

    test("renders entities Markdown can express and drops the rest", () => {
        const text = "bold italic link plain";
        const entities: EntityTuple[] = [["Bold", 0, 4], ["Italic", 5, 6], ["TextUrl", 12, 4, "https://t.me/"], ["Underline", 17, 5], ["Url", 12, 4]];
        assert.equal(markdown.render({ text, entities: entities.map(toEntity) }), "**bold** __italic__ [link](https://t.me/) plain");
    });

    test("styles may contain code", () => {
        const cases: [string, string, EntityTuple[]][] = [
            ["**Use `npm install` first**", "Use npm install first", [["Bold", 0, 4], ["Code", 4, 11], ["Bold", 15, 6]]],
            ["**`npm`**", "npm", [["Code", 0, 3]]],
            ["**Run `a`** then **run `b`**", "Run a then run b", [["Bold", 0, 4], ["Code", 4, 1], ["Bold", 11, 4], ["Code", 15, 1]]],
            ["__see `a` and `b`__ **c**", "see a and b c", [["Italic", 0, 4], ["Code", 4, 1], ["Italic", 5, 5], ["Code", 10, 1], ["Bold", 12, 1]]],
            ["**x** **y `a` z** **w**", "x y a z w", [["Bold", 0, 1], ["Bold", 2, 2], ["Code", 4, 1], ["Bold", 5, 2], ["Bold", 8, 1]]],
            ["**__a `b` c__**", "a b c", [["Bold", 0, 2], ["Italic", 0, 2], ["Code", 2, 1], ["Bold", 3, 2], ["Italic", 3, 2]]],
            ["**top\n```js\nx\n```\nend**", "top\nx\n\nend", [["Bold", 0, 4], ["PreCode", 4, 2, "js"], ["Bold", 6, 4]]],
            ["**see [t](t.me) `a`**", "see t a", [["Bold", 0, 4], ["TextUrl", 4, 1, "http://t.me/"], ["Bold", 4, 1], ["Bold", 5, 1], ["Code", 6, 1]]],
        ];
        for (const [source, text, entities] of cases) assert.deepEqual(plain(markdown.parse(source)), { text, entities }, source);
    });

    test("the number of entities has no limit", () => {
        const code = "`a` ".repeat(150000);
        assert.equal(parseMarkdown({ text: `${code}[a](t.me)`, entities: [] }).entities.length, 150001);
        assert.equal(parseMarkdown({ text: `**a \`b\` c** ${"**a** ".repeat(150000)}**a \`b\` c**`, entities: [] }).entities.length, 150004);
    });

    test("stray markers around code stay in the text", () => {
        for (const source of ["2 ** 3 `a` 4 ** 5", "5** `a` **b", "**a `b` c", "a `b` c**", "**a `b` **c"]) {
            const { text, entities } = plain(markdown.parse(source));
            assert.equal(text, source.replaceAll("`", ""), source);
            assert.deepEqual(entities.map(([type]) => type), ["Code"], source);
        }
        assert.deepEqual(plain(markdown.parse("a ** b `c` **d** e")), { text: "a ** b c d e", entities: [["Code", 7, 1], ["Bold", 9, 1]] });
        assert.deepEqual(plain(markdown.parse("**a `b`** 2 ** 3")), { text: "a b 2 ** 3", entities: [["Bold", 0, 2], ["Code", 2, 1]] });
    });

    test("strict parsing does not join styles across code", () => {
        assert.deepEqual(plain(markdown.parse("**Use `npm` first**", { strict: true })), { text: "**Use npm first**", entities: [["Code", 6, 3]] });
    });

    test("keeps nested and overlapping styles", () => {
        const cases: [string, EntityTuple[], string][] = [
            ["hello big world", [["Bold", 0, 15], ["Italic", 6, 3]], "**hello __big__ world**"],
            ["hello big world", [["Bold", 0, 9], ["Italic", 6, 9]], "**hello **__**big** world__"],
            ["big word", [["Bold", 0, 3], ["Italic", 0, 3], ["Strikethrough", 4, 4]], "**__big__** ~~word~~"],
            ["see the link", [["Bold", 0, 12], ["TextUrl", 8, 4, "https://t.me/"]], "**see the **[**link**](https://t.me/)"],
        ];
        for (const [text, tuples, expected] of cases) {
            const entities = tuples.map(toEntity);
            const rendered = markdown.render({ text, entities });
            assert.equal(rendered, expected);
            assert.deepEqual(plain(markdown.parse(rendered)), plain(normalize({ text, entities })));
        }
    });

    test("keeps the formatting of a text that looks like Markdown", () => {
        assert.equal(markdown.render({ text: "Title\na || b || c", entities: [toEntity(["Bold", 0, 5])] }), "**Title**\na || b || c");
    });
});

describe("entities a program passes itself", () => {
    test("overlapping entities of one kind keep their ranges around a link", () => {
        const url = "http://t.me/";
        const cases: [string, EntityTuple[], string, EntityTuple[]][] = [
            ["ab [cd](t.me) ef", [["Bold", 0, 16], ["Bold", 4, 1]], "ab cd ef", [["Bold", 0, 3], ["TextUrl", 3, 2, url], ["Bold", 3, 2], ["Bold", 3, 1], ["Bold", 5, 3]]],
            ["ab [cd](t.me) ef", [["Bold", 0, 5], ["Bold", 1, 15]], "ab cd ef", [["Bold", 0, 3], ["Bold", 1, 2], ["TextUrl", 3, 2, url], ["Bold", 3, 2], ["Bold", 3, 1], ["Bold", 5, 3]]],
            ["[cd](t.me) @abcd e", [["Bold", 0, 18], ["Bold", 1, 16], ["Mention", 11, 5]], "cd @abcd e", [["TextUrl", 0, 2, url], ["Bold", 0, 2], ["Bold", 0, 2], ["Bold", 2, 1], ["Bold", 2, 1], ["Bold", 3, 7], ["Bold", 3, 6], ["Mention", 3, 5]]],
        ];
        for (const [text, given, expected, entities] of cases) {
            assert.deepEqual(plain(parseMarkdown({ text, entities: given.map(toEntity) })), { text: expected, entities });
        }
    });

    test("overlapping code and quotes and styles over code keep their ranges", () => {
        const cases: [string, EntityTuple[], string, EntityTuple[]][] = [
            ["0123456789abcdef", [["Code", 0, 10], ["Pre", 5, 10]], "0123456789abcdef", [["Code", 0, 10], ["Pre", 5, 10]]],
            ["0123456789 **ab**", [["Bold", 0, 11], ["Code", 5, 3]], "0123456789 ab", [["Bold", 0, 11], ["Code", 5, 3], ["Bold", 11, 2]]],
            ["0123 **ab** 45", [["Italic", 0, 14], ["Code", 1, 2]], "0123 ab 45", [["Italic", 0, 10], ["Code", 1, 2], ["Bold", 5, 2]]],
            ["01 **ab** 23", [["BlockQuote", 0, 3], ["BlockQuote", 1, 11]], "01 ab 23", [["BlockQuote", 0, 3], ["BlockQuote", 1, 7], ["Bold", 3, 2]]],
        ];
        for (const [text, given, expected, entities] of cases) {
            assert.deepEqual(plain(parseMarkdown({ text, entities: given.map(toEntity) })), { text: expected, entities });
        }
    });

    test("a text without markup keeps them as they are", () => {
        const entities: EntityTuple[] = [["Bold", 0, 17], ["TextUrl", 0, 11, "http://t.me/"], ["BlockQuote", 6, 5]];
        assert.deepEqual(plain(parseMarkdown({ text: "hello quote world", entities: entities.map(toEntity) })), { text: "hello quote world", entities });
    });

    test("they end with the text", () => {
        const given: EntityTuple[] = [["Bold", 0, 1000], ["BlockQuote", 6, 1000], ["Code", 1000000000, 1]];
        assert.deepEqual(plain(parseMarkdown({ text: "hello **[a](t.me)**", entities: given.map(toEntity) })), {
            text: "hello a",
            entities: [["Bold", 0, 6], ["BlockQuote", 6, 1], ["TextUrl", 6, 1, "http://t.me/"], ["Bold", 6, 1], ["Bold", 6, 1]],
        });
    });

    test("no character gains or loses a given entity, whatever overlaps", () => {
        const random = seededRandom(11);
        const kinds: EntityTuple[] = [["Bold", 0, 0], ["Italic", 0, 0], ["Spoiler", 0, 0], ["Mention", 0, 0], ["PreCode", 0, 0, "given"], ["TextUrl", 0, 0, "https://given.example/"], ["BlockQuote", 0, 0]];
        const covering = (entities: readonly EntityTuple[], index: number) =>
            kinds
                .filter(([type, , , argument]) => entities.some(([t, offset, length, a]) => t === type && a === argument && offset <= index && index < offset + length))
                .map(([type]) => type);
        for (let n = 0; n < 1000; n++) {
            let next = 0x4e00;
            const words = () => Array.from({ length: random(1, 3) }, () => String.fromCharCode(next++)).join("");
            const text = Array.from({ length: random(1, 8) }, () => [`[${words()}](t.me/1)`, `\`${words()}\``, words(), ` ${words()} `][random(0, 3)]).join("");
            const given = Array.from({ length: random(1, 6) }, (): EntityTuple => {
                const [type, , , ...argument] = kinds[random(0, kinds.length - 1)];
                const offset = random(0, text.length - 1);
                return [type, offset, random(1, text.length - offset), ...argument];
            });
            const parsed = plain(parseMarkdown({ text, entities: given.map(toEntity) }));
            const characters = [...text].filter((char) => char >= "\u4e00");
            assert.deepEqual([...parsed.text].filter((char) => char >= "\u4e00"), characters);
            for (const [, offset, length] of parsed.entities) assert.ok(offset >= 0 && length > 0 && offset + length <= parsed.text.length, JSON.stringify({ text, given }));
            for (const char of characters) {
                assert.deepEqual(covering(parsed.entities, parsed.text.indexOf(char)), covering(given, text.indexOf(char)), JSON.stringify({ text, given }));
            }
        }
    });
});
