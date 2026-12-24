import { test } from "vitest";
import assert from "node:assert/strict";
import { Api } from "../../teleproto/tl";
import { HTMLParser } from "../../teleproto/compat/extensions/html";
import { MarkdownV2Parser } from "../../teleproto/compat/extensions/markdownv2";

test("deprecated HTMLParser helpers go through the formatting layer", () => {
    assert.equal(HTMLParser._escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;'&amp;'&lt;/a&gt;");
    assert.equal(HTMLParser._decode("&lt;&quot;&#x2014;&nbsp;&unknown;"), '<"—\u00a0&unknown;');
    assert.deepEqual(HTMLParser._readAttributes(` href="https://t.me/?a=1&amp;b=2" class=x expandable`), {
        href: "https://t.me/?a=1&b=2",
        class: "x",
        expandable: "",
    });
    const bold = HTMLParser._entityFor("strong", {}, 3, []);
    assert.ok(bold instanceof Api.MessageEntityBold);
    assert.deepEqual([bold.offset, bold.length], [3, 0]);
    assert.ok(HTMLParser._entityFor("a", { href: "tg://user?id=42" }, 0, []) instanceof Api.MessageEntityMentionName);
    assert.ok(HTMLParser._entityFor("tg-emoji", { "emoji-id": "5368324170671202286" }, 0, []) instanceof Api.MessageEntityCustomEmoji);
    assert.equal(HTMLParser._entityFor("a", {}, 0, []), undefined);
    assert.equal(HTMLParser._entityFor("unknown", {}, 0, []), undefined);
    assert.deepEqual(HTMLParser._markupFor(new Api.MessageEntityItalic({ offset: 0, length: 1 }), "a"), ["<em>", "</em>"]);
    assert.equal(HTMLParser._markupFor(new Api.MessageEntityMention({ offset: 0, length: 1 }), "@"), null);
    assert.equal(HTMLParser._esc["&"], "&amp;");
    assert.ok("<b>x</b>".match(HTMLParser._tag));
    assert.ok("&amp;".match(HTMLParser._ref));
    assert.ok("href=x".match(HTMLParser._attr));
});

test("HTMLParser parses and renders through the formatting layer", () => {
    const [text, entities] = HTMLParser.parse("  <b>bold</b> 2 < 3  ");
    assert.equal(text, "bold 2 < 3");
    assert.deepEqual(entities.map((entity) => [entity.className, entity.offset, entity.length]), [["MessageEntityBold", 0, 4]]);
    assert.equal(HTMLParser.unparse(text, entities), "<strong>bold</strong> 2 &lt; 3");
});

test("links and addresses in a message are rendered as links", () => {
    const text = "t.me/a?b=1&c a@b.co";
    const entities = [new Api.MessageEntityUrl({ offset: 0, length: 12 }), new Api.MessageEntityEmail({ offset: 13, length: 6 })];
    assert.equal(HTMLParser.unparse(text, entities), '<a href="t.me/a?b=1&amp;c">t.me/a?b=1&amp;c</a> <a href="mailto:a@b.co">a@b.co</a>');
    assert.deepEqual(HTMLParser._markupFor(entities[1], text), ['<a href="mailto:a@b.co">', "</a>"]);
    assert.equal(MarkdownV2Parser.unparse(text, entities), "[t\\.me/a?b\\=1&c](t.me/a?b=1&c) [a@b\\.co](mailto:a@b.co)");
});
