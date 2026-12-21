import { test } from "vitest";
import assert from "node:assert/strict";
import { Api } from "../../teleproto/tl";
import { HTMLParser } from "../../teleproto/extensions/html";

function spans(entities: Api.TypeMessageEntity[]) {
    return entities.map((entity) => {
        const span: unknown[] = [entity.className, entity.offset, entity.length];
        if (entity instanceof Api.MessageEntityPre) span.push(entity.language);
        if (entity instanceof Api.MessageEntityTextUrl) span.push(entity.url);
        return span;
    });
}

function parse(html: string) {
    const [text, entities] = HTMLParser.parse(html);
    return [text, spans(entities)];
}

test("bare < and > around a tag are kept as text", () => {
    assert.deepEqual(parse("<b>Check</b>: 2 < 3 and 5 > 4"), [
        "Check: 2 < 3 and 5 > 4",
        [["MessageEntityBold", 0, 5]],
    ]);
});

test("bare < and > inside pre count towards its length", () => {
    assert.deepEqual(parse("<pre>1 < 2 && 2 > 1</pre>"), [
        "1 < 2 && 2 > 1",
        [["MessageEntityPre", 0, 14, ""]],
    ]);
});

test("< before a digit, space or symbol is not a tag", () => {
    assert.deepEqual(parse("<i>i</i> <3 you >_<"), ["i <3 you >_<", [["MessageEntityItalic", 0, 1]]]);
    assert.deepEqual(parse("a <> b, x <= y >= z, a<-b->c"), ["a <> b, x <= y >= z, a<-b->c", []]);
    assert.deepEqual(parse("<b>1<2</b>>0"), ["1<2>0", [["MessageEntityBold", 0, 3]]]);
});

test("tags keep working next to bare angle brackets", () => {
    const html =
        "<B>bold <i>both</i></B> <code>a < b</code> > c<br>" +
        '<pre><code class="language-ts">x > 0</code></pre>' +
        '<a href="https://example.com/?q=a>b&amp;r=1">link</a> < 1<br/>end';
    assert.deepEqual(parse(html), [
        "bold both a < b > c\nx > 0link < 1\nend",
        [
            ["MessageEntityItalic", 5, 4],
            ["MessageEntityBold", 0, 9],
            ["MessageEntityCode", 10, 5],
            ["MessageEntityPre", 20, 5, "ts"],
            ["MessageEntityTextUrl", 25, 4, "https://example.com/?q=a>b&r=1"],
        ],
    ]);
});

test("escaped and bare angle brackets decode to the same text", () => {
    assert.deepEqual(parse("&lt;b&gt; is not a tag, 1 < 2 > 0"), ["<b> is not a tag, 1 < 2 > 0", []]);
});

test("comments and declarations are still dropped", () => {
    assert.deepEqual(parse("<b>Report</b><!-- internal draft --> 2 < 3 > 1"), [
        "Report 2 < 3 > 1",
        [["MessageEntityBold", 0, 6]],
    ]);
    assert.deepEqual(parse("<!DOCTYPE html>a<!-- multi\nline\ncomment --> b <?pi?></ 3> < c > d"), [
        "a b  < c > d",
        [],
    ]);
});

test("a closed comment is dropped whole even with < and > inside", () => {
    assert.deepEqual(parse("A<!-- <br><3 draft -->B <b>C</b> 2 < 3 > 1"), [
        "AB C 2 < 3 > 1",
        [["MessageEntityBold", 3, 1]],
    ]);
    assert.deepEqual(parse("A<!-- <br>< 3, internal -->B"), ["AB", []]);
    assert.deepEqual(parse('<a href="x<!--y-->">l</a>'), [
        "l",
        [["MessageEntityTextUrl", 0, 1, "x<!--y-->"]],
    ]);
});

test("an unclosed comment hides the rest of the input", () => {
    assert.deepEqual(parse("A<!-- <br><3 draft >B <b>C</b>"), ["A", []]);
    assert.deepEqual(parse("a<!-- note"), ["a", []]);
    assert.deepEqual(parse("A<!-- draft\nB"), ["A", []]);
    assert.deepEqual(parse("<a href='x<!--y'>l</a> z"), [
        "l z",
        [["MessageEntityTextUrl", 0, 1, "x<!--y"]],
    ]);
});

test("--!> also closes a comment", () => {
    assert.deepEqual(parse("A<!-- <br><3 draft --!>B <b>C</b>"), [
        "AB C",
        [["MessageEntityBold", 3, 1]],
    ]);
    assert.deepEqual(parse("a<!-- foo --!>b<!-- bar -->c"), ["abc", []]);
});

test("<!--> and <!---> are empty comments", () => {
    assert.deepEqual(parse("a<!-->b-->c"), ["ab-->c", []]);
    assert.deepEqual(parse("a<!--->b-->c"), ["ab-->c", []]);
});

test("a processing instruction or declaration before a comment cannot swallow it", () => {
    assert.deepEqual(parse("A<?pi it's ok?><!-- don't <br><3 draft -->B <b>C</b>"), [
        "AB C",
        [["MessageEntityBold", 3, 1]],
    ]);
    assert.deepEqual(parse("A<?pi it's ok?><!-- don't <br><3 draft >B <b>C</b>"), ["A", []]);
    assert.deepEqual(parse("A<!note it's ok><!-- don't <br><3 draft -->B <b>C</b>"), [
        "AB C",
        [["MessageEntityBold", 3, 1]],
    ]);
    assert.deepEqual(parse("A<!note it's ok><!-- don't <br><3 draft >B <b>C</b>"), ["A", []]);
});

test("<?...> and <!...> declarations end at the first >", () => {
    assert.deepEqual(parse('A<?pi x="a>b"?>B'), ['Ab"?>B', []]);
    assert.deepEqual(parse("<!DOCTYPE html><b>x</b>"), ["x", [["MessageEntityBold", 0, 1]]]);
    assert.deepEqual(parse('<a href="https://example.com/?q=it\'s>1">l</a>'), [
        "l",
        [["MessageEntityTextUrl", 0, 1, "https://example.com/?q=it's>1"]],
    ]);
});

test("quotes left over from a declaration cannot hide a following comment", () => {
    for (const q of ["'", '"']) {
        for (const prefix of [`A<?pi test=${q}x>0 and y<z${q}?>`, `A<!note test=${q}x>0 and y<z${q}>`]) {
            const comment = `<!-- don${q}t <br>draft isn${q}t ready`;
            assert.deepEqual(parse(`${prefix}${comment} -->B <b>C</b>`), [
                "A0 and yB C",
                [["MessageEntityBold", 10, 1]],
            ]);
            assert.deepEqual(parse(`${prefix}${comment} >B <b>C</b>`), ["A0 and y", []]);
        }
    }
});

test("quoted attribute values allow spaces around = and keep > and comment-like text", () => {
    assert.deepEqual(
        parse(`<a href = "https://e.com/?q=a>b&amp;c<!--x-->">l</a> <a href= 'https://e.com/?q=it"s>1'>m</a>`),
        [
            "l m",
            [
                ["MessageEntityTextUrl", 0, 1, "https://e.com/?q=a>b&c<!--x-->"],
                ["MessageEntityTextUrl", 2, 1, 'https://e.com/?q=it"s>1'],
            ],
        ]
    );
});

test("a comparison like x<y before an apostrophe cannot swallow the next tag", () => {
    assert.deepEqual(parse("<b>x<y isn't allowed</b>"), ["x<y isn't allowed", [["MessageEntityBold", 0, 17]]]);
    assert.deepEqual(parse(`If x<y, don't use <a href="https://example.com">this</a>.`), [
        "If x<y, don't use this.",
        [["MessageEntityTextUrl", 18, 4, "https://example.com"]],
    ]);
    assert.deepEqual(parse("If x<y, don't retry. <!-- <br><3 draft -->Done"), ["If x<y, don't retry. Done", []]);
});

test("unparse escapes angle brackets and parses back to the same text and entities", () => {
    const [text, entities] = HTMLParser.parse(
        "<b>if a < b</b> and <code>b > c</code>: <i><3</i> &lt;b&gt;literal&lt;/b&gt;"
    );
    assert.equal(text, "if a < b and b > c: <3 <b>literal</b>");
    const html = HTMLParser.unparse(text, entities);
    assert.match(html, /&lt;b&gt;literal&lt;\/b&gt;/);
    const [again, againEntities] = HTMLParser.parse(html);
    assert.equal(again, text);
    assert.deepEqual(spans(againEntities), spans(entities));
});
