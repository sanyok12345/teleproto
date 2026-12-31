import { describe, test } from "vitest";
import assert from "node:assert/strict";
import { parseHtml } from "../../teleproto/formatting/html/parseHtml";
import { renderHtml } from "../../teleproto/formatting/html/renderHtml";
import { normalize } from "../../teleproto/formatting/normalize/normalize";
import { FormattingError } from "../../teleproto/formatting/FormattingError";
import { fixtures, fromEntity, seededRandom, toEntity, type EntityTuple } from "./fixtures";

type HtmlCase = { line: number; html: string; text?: string; entities?: EntityTuple[]; error?: string };

function parsed(html: string, strict = false) {
    const result = parseHtml(html, { strict });
    return { text: result.text, entities: result.entities.map(fromEntity) };
}

const OTHER_NAMED_REFERENCE = /&(?!(?:lt|gt|amp|quot)\b)[A-Za-z]+;/;

describe("parse_html", () => {
    for (const c of fixtures.parseHtml as HtmlCase[]) {
        test(`#${c.line} ${JSON.stringify(c.html)}`, () => {
            if (c.error !== undefined) {
                assert.throws(() => parseHtml(c.html, { strict: true }), (error: unknown) => {
                    assert.ok(error instanceof FormattingError);
                    assert.equal(error.message, c.error);
                    return true;
                });
                assert.doesNotThrow(() => parseHtml(c.html));
                return;
            }
            const expected = { text: c.text, entities: c.entities };
            assert.deepEqual(parsed(c.html, true), expected);
            if (!OTHER_NAMED_REFERENCE.test(c.html)) assert.deepEqual(parsed(c.html), expected);
        });
    }
});

describe("lenient html", () => {
    test("bare angle brackets stay in the text", () => {
        assert.deepEqual(parsed("<b>Check</b>: 2 < 3 and 5 > 4"), { text: "Check: 2 < 3 and 5 > 4", entities: [["Bold", 0, 5]] });
        assert.deepEqual(parsed("<pre>1 < 2 && 2 > 1</pre>"), { text: "1 < 2 && 2 > 1", entities: [["Pre", 0, 14]] });
        assert.deepEqual(parsed("<i>i</i> <3 you >_<"), { text: "i <3 you >_<", entities: [["Italic", 0, 1]] });
        assert.deepEqual(parsed("a <> b, x <= y >= z, a<-b->c"), { text: "a <> b, x <= y >= z, a<-b->c", entities: [] });
        assert.deepEqual(parsed("<code>if (a<b) {}</code> ok"), { text: "if (a<b) {} ok", entities: [["Code", 0, 11]] });
        assert.deepEqual(parsed("<b>x<y isn't allowed</b>"), { text: "x<y isn't allowed", entities: [["Bold", 0, 17]] });
        assert.deepEqual(parsed("If x<y, don't use <a href=\"https://e.com\">this</a>"), {
            text: "If x<y, don't use this",
            entities: [["TextUrl", 18, 4, "https://e.com/"]],
        });
    });

    test("long texts full of unclosed tags are read quickly", () => {
        for (const piece of ["<", "<b", "</", '<a href="']) {
            const source = piece.repeat(Math.floor(65536 / piece.length));
            const started = performance.now();
            assert.equal(parseHtml(source).text, source);
            assert.ok(performance.now() - started < 2000, JSON.stringify(piece));
        }
    });

    test("long texts full of tags that close nothing are read quickly", () => {
        const sources: [string, string, number][] = [
            ["<b>".repeat(20000) + "</i>".repeat(20000) + "x", "x", 20000],
            ["<i>".repeat(20000) + "<b>".repeat(20000) + "x" + "</i>".repeat(20000), "x", 40000],
            ["</".repeat(40000) + "a <b>x</b>", "</".repeat(40000) + "a x", 1],
        ];
        for (const [source, text, count] of sources) {
            const started = performance.now();
            const result = parseHtml(source);
            assert.ok(performance.now() - started < 1000, source.slice(0, 20));
            assert.equal(result.text, text);
            assert.equal(result.entities.length, count);
        }
    });

    test("NUL ends a tag and other spaces only do in lenient HTML", () => {
        const errors: [string, string][] = [
            ["<b a=b \0c>x</b>", 'Empty attribute name in the tag "b" at byte offset 0'],
            ["<b a=b\0>x</b>", "Unclosed start tag at byte offset 0"],
            ["<b>x</b\u00a0>", 'Unmatched end tag at byte offset 4, expected "</b>", found "</b\u00a0>"'],
        ];
        for (const [source, message] of errors) assert.throws(() => parseHtml(source, { strict: true }), { message });
        assert.deepEqual(parsed("<b>x</b\u00a0>"), { text: "x", entities: [["Bold", 0, 1]] });
    });

    test("comments, declarations and unknown tags are dropped", () => {
        assert.deepEqual(parsed("<b>Report</b><!-- draft <br> --> 2 < 3"), { text: "Report 2 < 3", entities: [["Bold", 0, 6]] });
        assert.deepEqual(parsed("a<!-->b<!--->c<!-- x --!>d"), { text: "abcd", entities: [] });
        assert.deepEqual(parsed("a<!-- never closed"), { text: "a", entities: [] });
        assert.deepEqual(parsed("<!DOCTYPE html><?xml version='1.0'?><p>a</p><div>b</div>"), { text: "ab", entities: [] });
    });

    test("br becomes a newline", () => {
        assert.deepEqual(parsed("a<br>b<br/>c<BR />d"), { text: "a\nb\nc\nd", entities: [] });
    });

    test("unquoted attribute values may contain any character but space and >", () => {
        assert.deepEqual(parsed("<a href=https://Example.com/Path?q=1>l</a>"), {
            text: "l",
            entities: [["TextUrl", 0, 1, "https://example.com/Path?q=1"]],
        });
        assert.deepEqual(parsed("<a HREF=tg://user?id=123>u</a>"), { text: "u", entities: [["MentionName", 0, 1, "123"]] });
        assert.deepEqual(parsed("<a HREF='tg://user?id=123'>u</a>"), { text: "u", entities: [] });
    });

    test("unclosed tags end with the text and stray end tags are ignored", () => {
        assert.deepEqual(parsed("<b>open"), { text: "open", entities: [["Bold", 0, 4]] });
        assert.deepEqual(parsed("<b>x</i>y</b>"), { text: "xy", entities: [["Bold", 0, 2]] });
        assert.deepEqual(parsed("<b>a<i>b</b>c</i>"), { text: "abc", entities: [["Bold", 0, 2], ["Italic", 1, 2]] });
        assert.deepEqual(parsed("x</b>y"), { text: "xy", entities: [] });
        assert.deepEqual(parsed("<i>a</i"), { text: "a</i", entities: [["Italic", 0, 4]] });
    });

    test("invalid values drop the entity instead of failing", () => {
        assert.deepEqual(parsed('<tg-emoji emoji-id="abc">👍</tg-emoji>'), { text: "👍", entities: [] });
        assert.deepEqual(parsed('<tg-time unix="10" format="x">t</tg-time>'), { text: "t", entities: [] });
        assert.deepEqual(parsed("<span>s</span><span class=\"x tg-spoiler\">t</span>"), { text: "st", entities: [["Spoiler", 1, 1]] });
        assert.deepEqual(parsed("&#xD83D;&#xDE00;"), { text: "\ufffd\ufffd", entities: [] });
    });

    test("the tg-date tag of earlier versions still works", () => {
        assert.deepEqual(parsed('<tg-date timestamp="1700000000" short-time day-of-week>t</tg-date>'), {
            text: "t",
            entities: [["FormattedDate", 0, 1, 1700000000, 2 | 32]],
        });
        assert.throws(() => parseHtml("<tg-date timestamp=1>t</tg-date>", { strict: true }), {
            message: 'Unsupported start tag "tg-date" at byte offset 0',
        });
    });

    test("the spoiler tag of earlier versions still works", () => {
        assert.deepEqual(parsed("<spoiler>secret</spoiler> text"), { text: "secret text", entities: [["Spoiler", 0, 6]] });
        assert.throws(() => parseHtml("<spoiler>secret</spoiler>", { strict: true }), {
            message: 'Unsupported start tag "spoiler" at byte offset 0',
        });
    });

    test("all HTML named references are decoded", () => {
        assert.deepEqual(parsed("&lt;&gt;&amp;&quot;|&nbsp;|&mdash;|&laquo;x&raquo;|&copy 1|&hellip;|&#8212;&#x2014;"), {
            text: '<>&"|\u00a0|—|«x»|© 1|…|——', entities: [],
        });
        assert.deepEqual(parsed("&amp;nbsp; &nosuch; &mdashx &"), { text: "&nbsp; &nosuch; &mdashx &", entities: [] });
        assert.deepEqual(parsed('<a href="t.me/?a=1&copy=2&amp;q=caf&eacute;">x</a>').entities, [["TextUrl", 0, 1, "http://t.me/?a=1&copy=2&q=café"]]);
    });

    test("references named like the members of an object stay in the text", () => {
        for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
            const source = `a &${name}; b &${name} c`;
            assert.deepEqual(parsed(source), { text: source, entities: [] });
            assert.deepEqual(parsed(source, true), { text: source, entities: [] });
            assert.deepEqual(parsed(`<a href="https://t.me/?a=1&${name}=2">x</a>`).entities, [["TextUrl", 0, 1, `https://t.me/?a=1&${name}=2`]]);
        }
    });

    test("strict HTML decodes only the four named references Telegram knows", () => {
        assert.deepEqual(parsed("&lt;&gt;&amp;&quot;&nbsp;&mdash;&#8212;", true), { text: '<>&"&nbsp;&mdash;—', entities: [] });
    });
});

describe("render", () => {
    test("renders every entity Telegram HTML has", () => {
        const text = "bold italic under strike spoiler code pre lang link user 👍 date quote";
        const entities: EntityTuple[] = [
            ["Bold", 0, 4],
            ["Italic", 5, 6],
            ["Underline", 12, 5],
            ["Strikethrough", 18, 6],
            ["Spoiler", 25, 7],
            ["Code", 33, 4],
            ["Pre", 38, 3],
            ["PreCode", 42, 4, 'a"b'],
            ["TextUrl", 47, 4, "https://t.me/?a=1&b=<2>"],
            ["MentionName", 52, 4, "42"],
            ["CustomEmoji", 57, 2, "5368324170671202286"],
            ["FormattedDate", 60, 4, 1700000000, 2 | 8 | 32],
            ["ExpandableBlockQuote", 65, 5],
        ];
        assert.equal(
            renderHtml({ text, entities: entities.map(toEntity) }),
            "<strong>bold</strong> <em>italic</em> <u>under</u> <del>strike</del> <tg-spoiler>spoiler</tg-spoiler> " +
                '<code>code</code> <pre>pre</pre> <pre><code class="language-a&quot;b">lang</code></pre> ' +
                '<a href="https://t.me/?a=1&amp;b=&lt;2&gt;">link</a> <a href="tg://user?id=42">user</a> ' +
                '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji> <tg-time unix="1700000000" format="wdt">date</tg-time> ' +
                "<blockquote expandable>quote</blockquote>"
        );
    });

    test("escapes text and leaves found entities as plain text", () => {
        assert.equal(
            renderHtml({ text: "a<b & \"c\" @user", entities: [toEntity(["Mention", 11, 5]), toEntity(["Bold", 0, 3])] }),
            '<strong>a&lt;b</strong> &amp; "c" @user'
        );
    });

    test("parsing rendered HTML gives back the same normalized text", () => {
        const random = seededRandom(237);
        const alphabet = ["a", "b", " ", "\n", "<", ">", "&", '"', "'", "👍", "é", ";", "#", "\u200b"];
        const kinds: EntityTuple[] = [
            ["Bold", 0, 0],
            ["Italic", 0, 0],
            ["Underline", 0, 0],
            ["Strikethrough", 0, 0],
            ["Spoiler", 0, 0],
            ["Code", 0, 0],
            ["Pre", 0, 0],
            ["PreCode", 0, 0, "ts"],
            ["TextUrl", 0, 0, "https://t.me/a?b=1&c=<d>"],
            ["MentionName", 0, 0, "7"],
            ["CustomEmoji", 0, 0, "12345"],
            ["FormattedDate", 0, 0, 1700000000, 1],
            ["FormattedDate", 0, 0, 1700000000, 4 | 16],
            ["BlockQuote", 0, 0],
            ["ExpandableBlockQuote", 0, 0],
        ];
        let checked = 0;
        for (let n = 0; n < 3000; n++) {
            const chars = Array.from({ length: random(1, 30) }, () => alphabet[random(0, alphabet.length - 1)]);
            const starts: number[] = [];
            let length = 0;
            for (const char of chars) {
                starts.push(length);
                length += char.length;
            }
            starts.push(length);
            const entities = Array.from({ length: random(0, 8) }, () => {
                const [type, , , ...rest] = kinds[random(0, kinds.length - 1)];
                const from = random(0, chars.length);
                const to = random(from, chars.length);
                return toEntity([type, starts[from], starts[to] - starts[from], ...rest]);
            });
            const expected = normalize({ text: chars.join(""), entities });
            const rendered = renderHtml(expected);
            const actual = normalize(parseHtml(rendered, { strict: true }));
            assert.deepEqual(
                { text: actual.text, entities: actual.entities.map(fromEntity) },
                { text: expected.text, entities: expected.entities.map(fromEntity) },
                rendered
            );
            checked++;
        }
        assert.equal(checked, 3000);
    });
});
