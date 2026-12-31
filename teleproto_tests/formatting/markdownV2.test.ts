import { describe, test } from "vitest";
import assert from "node:assert/strict";
import { parseMarkdownV2 } from "../../teleproto/formatting/markdownV2/parseMarkdownV2";
import { renderMarkdownV2 } from "../../teleproto/formatting/markdownV2/renderMarkdownV2";
import { normalize } from "../../teleproto/formatting/normalize/normalize";
import { FormattingError } from "../../teleproto/formatting/FormattingError";
import { fixtures, fromEntity, seededRandom, toEntity, type EntityTuple } from "./fixtures";

type MarkdownCase = { line: number; markdown: string; text?: string; entities?: EntityTuple[]; error?: string };

function parsed(markdown: string, strict = false) {
    const result = parseMarkdownV2(markdown, { strict });
    return { text: result.text, entities: result.entities.map(fromEntity) };
}

function checkCase(c: MarkdownCase) {
    if (c.error !== undefined) {
        assert.throws(() => parseMarkdownV2(c.markdown, { strict: true }), (error: unknown) => {
            assert.ok(error instanceof FormattingError);
            assert.equal(error.message, c.error);
            return true;
        });
        assert.doesNotThrow(() => parseMarkdownV2(c.markdown));
        return;
    }
    const expected = { text: c.text, entities: c.entities };
    assert.deepEqual(parsed(c.markdown, true), expected);
    assert.deepEqual(parsed(c.markdown), expected);
}

describe("parse_markdown_v2", () => {
    test("#1475 every ASCII character alone and escaped", () => {
        const reserved = "]()>#+-=|{}.!";
        const begin = "_*[~`>";
        for (let code = 1; code < 126; code++) {
            const c = String.fromCharCode(code);
            if (begin.includes(c)) continue;
            if (!reserved.includes(c)) {
                checkCase({ line: 1482, markdown: c, text: c, entities: [] });
            } else {
                checkCase({ line: 1484, markdown: c, error: `Character '${c}' is reserved and must be escaped with the preceding '\\'` });
                checkCase({ line: 1488, markdown: `\\${c}`, text: c, entities: [] });
            }
        }
    });

    for (const c of fixtures.parseMarkdownV2 as MarkdownCase[]) {
        test(`#${c.line} ${JSON.stringify(c.markdown)}`, () => checkCase(c));
    }

    test("a carriage return may stand beside the mark of a collapsed quote", () => {
        for (const [markdown, text, length] of [[">a||\r\nb", "a\r\nb", 3], [">a\r||\nb", "a\r\nb", 3], [">\r||>\nb", "\r\nb", 2]] as const) {
            assert.deepEqual(parsed(markdown, true), { text, entities: [["ExpandableBlockQuote", 0, length]] });
        }
        assert.throws(() => parsed(">a||\r\r\nb", true), { message: "Can't find end of Spoiler entity at byte offset 2" });
    });
});

describe("lenient markdownV2", () => {
    test("long texts full of unescaped characters are read quickly", () => {
        for (const piece of [".", "[", "[a](", "a. b! "]) {
            const source = piece.repeat(Math.floor(65536 / piece.length));
            const started = performance.now();
            assert.equal(parseMarkdownV2(source).text, source);
            assert.ok(performance.now() - started < 2000, JSON.stringify(piece));
        }
    });

    test("long texts full of quotes are read quickly", () => {
        const started = performance.now();
        const { text, entities } = parseMarkdownV2(">a\n\n".repeat(200000));
        assert.ok(performance.now() - started < 2000);
        assert.equal(text, "a\n\n".repeat(200000));
        assert.equal(entities.length, 200000);
    });

    test("unescaped reserved characters stay in the text", () => {
        assert.deepEqual(parsed("1 + 1 = 2. Done!"), { text: "1 + 1 = 2. Done!", entities: [] });
        assert.deepEqual(parsed("*a* (b) {c} #d -e |f|"), { text: "a (b) {c} #d -e |f|", entities: [["Bold", 0, 1]] });
        assert.deepEqual(parsed("x > y"), { text: "x > y", entities: [] });
    });

    test("unclosed markers stay in the text", () => {
        assert.deepEqual(parsed("*bold"), { text: "*bold", entities: [] });
        assert.deepEqual(parsed("__under _a_"), { text: "__under a", entities: [["Italic", 8, 1]] });
        assert.deepEqual(parsed("[link](https://t.me"), { text: "[link](https://t.me", entities: [] });
        assert.deepEqual(parsed("`code"), { text: "`code", entities: [] });
        assert.deepEqual(parsed("![x](tg://emoji?id=0)"), { text: "![x](tg://emoji?id=0)", entities: [] });
    });
});

describe("render", () => {
    test("renders every entity MarkdownV2 has", () => {
        const text = "bold italic under strike spoiler code pre link user 👍 date";
        const entities: EntityTuple[] = [
            ["Bold", 0, 4],
            ["Italic", 5, 6],
            ["Underline", 12, 5],
            ["Strikethrough", 18, 6],
            ["Spoiler", 25, 7],
            ["Code", 33, 4],
            ["PreCode", 38, 3, "ts"],
            ["TextUrl", 42, 4, "https://t.me/(a)"],
            ["MentionName", 47, 4, "42"],
            ["CustomEmoji", 52, 2, "5368324170671202286"],
            ["FormattedDate", 55, 4, 1700000000, 1],
        ];
        assert.equal(
            renderMarkdownV2({ text, entities: entities.map(toEntity) }),
            "*bold* _italic_ __under__ ~strike~ ||spoiler|| `code` ```ts\npre``` [link](https://t.me/(a\\)) " +
                "[user](tg://user?id=42) ![👍](tg://emoji?id=5368324170671202286) ![date](tg://time?unix=1700000000&format=r)"
        );
    });

    test("escapes text, separates underscores and prefixes quote lines", () => {
        const escaped = renderMarkdownV2({ text: "a_b*c [d] (e) ~f~ `g` >h #i +j -k =l |m| {n} .o !p \\q", entities: [] });
        assert.equal(escaped, "a\\_b\\*c \\[d\\] \\(e\\) \\~f\\~ \\`g\\` \\>h \\#i \\+j \\-k \\=l \\|m\\| \\{n\\} \\.o \\!p \\\\q");
        assert.equal(
            renderMarkdownV2({ text: "ab", entities: [toEntity(["Underline", 0, 2]), toEntity(["Italic", 0, 1])] }),
            "__**_a_b__"
        );
        assert.equal(
            renderMarkdownV2({ text: "quote\nline\nafter", entities: [toEntity(["ExpandableBlockQuote", 0, 11])] }),
            ">quote\n>line||\nafter"
        );
    });

    test("a quote right after a code block that ends with a line break stays a quote", () => {
        const text = "code\nquote";
        const markdown = renderMarkdownV2({ text, entities: [toEntity(["Pre", 0, 5]), toEntity(["BlockQuote", 5, 5])] });
        assert.equal(markdown, "```\ncode```\n>quote");
        assert.deepEqual(parsed(markdown, true), { text, entities: [["Pre", 0, 4], ["BlockQuote", 5, 5]] });
    });

    test("parsing rendered MarkdownV2 gives back the same normalized text", () => {
        const random = seededRandom(2);
        const alphabet = ["a", "b", " ", "\n", "_", "*", "`", "\\", "[", "]", "(", ")", ">", "|", "~", "!", "👍"];
        const kinds: EntityTuple[] = [
            ["Bold", 0, 0],
            ["Italic", 0, 0],
            ["Underline", 0, 0],
            ["Strikethrough", 0, 0],
            ["Spoiler", 0, 0],
            ["Code", 0, 0],
            ["Pre", 0, 0],
            ["PreCode", 0, 0, "ts"],
            ["TextUrl", 0, 0, "https://t.me/a?b=(1)"],
            ["MentionName", 0, 0, "7"],
            ["CustomEmoji", 0, 0, "12345"],
            ["FormattedDate", 0, 0, 1700000000, 4 | 16 | 32],
            ["BlockQuote", 0, 0],
            ["ExpandableBlockQuote", 0, 0],
        ];
        for (let n = 0; n < 3000; n++) {
            const chars = Array.from({ length: random(1, 30) }, () => alphabet[random(0, alphabet.length - 1)]);
            const starts: number[] = [];
            let length = 0;
            for (const char of chars) {
                starts.push(length);
                length += char.length;
            }
            starts.push(length);
            const text = chars.join("");
            const entities = Array.from({ length: random(0, 8) }, () => {
                const [type, , , ...rest] = kinds[random(0, kinds.length - 1)];
                const from = random(0, chars.length);
                const to = random(from, chars.length);
                return toEntity([type, starts[from], starts[to] - starts[from], ...rest]);
            });
            const expected = normalize({ text, entities });
            const rendered = renderMarkdownV2(expected);
            const actual = normalize(parseMarkdownV2(rendered, { strict: true }));
            if (expected.entities.some((entity) => entity.type === "blockquote")) {
                assert.equal(renderMarkdownV2(actual), rendered, rendered);
                assert.equal(actual.text, expected.text, rendered);
            } else {
                assert.deepEqual(
                    { text: actual.text, entities: actual.entities.map(fromEntity) },
                    { text: expected.text, entities: expected.entities.map(fromEntity) },
                    rendered
                );
            }
        }
    });
});
