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

function plain(formatted: FormattedText) {
    return { text: formatted.text, entities: formatted.entities.map(fromEntity) };
}

describe("parse_markdown_v3", () => {
    for (const c of fixtures.parseMarkdownV3 as ParseCase[]) {
        test(`#${c.line} ${JSON.stringify(c.markdown)}${c.entities ? " with entities" : ""}${c.fix ? " fixed" : ""}`, () => {
            let parsed = parseMarkdown({ text: c.markdown, entities: (c.entities ?? []).map(toEntity) });
            if (c.fix) parsed = normalize(parsed, FIX);
            assert.deepEqual(plain(parsed), { text: c.text, entities: c.resultEntities });
            if (c.fix) {
                const rendered = getMarkdown(parsed);
                const reparsed = parseMarkdown(rendered);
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
                const parsed = normalize(parseMarkdown(text), FIX);
                if (JSON.stringify(plain(parsed)) === JSON.stringify(plain(text))) break;
                text = parsed;
            }
            assert.deepEqual(plain(parseMarkdown(text)), plain(text));
            const rendered = getMarkdown(text);
            assert.ok(
                JSON.stringify(plain(rendered)) === JSON.stringify(plain(text)) ||
                    JSON.stringify(plain(parseMarkdown(rendered))) === JSON.stringify(plain(text)),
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
