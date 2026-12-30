import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api, Rich } from "../../teleproto";

const id = bigInt(7);
const caption = new Api.PageCaption({ text: Rich.text("caption"), credit: Rich.text("author") });
const url = new Api.InlineButtonTypeUrl({ url: "https://a.b?c&d" });
const paragraph = (text: string) => new Api.PageBlockParagraph({ text: Rich.text(text) });

const looksOf = (text: Api.TypeRichText) => [Rich.renderRichText(text), Rich.renderRichText(text, "md"), Rich.renderRichText(text, "html")];
const formsOf = (block: Api.TypePageBlock) => [Rich.toPlainText([block]), Rich.toMarkdown([block]), Rich.toHtml([block])];

test("texts keep their style where the format has one", () => {
    const looks: [Api.TypeRichText, string, string, string][] = [
        [Rich.text("a*b<c"), "a*b<c", "a\\*b<c", "a*b&lt;c"],
        [Rich.bold("a"), "a", "**a**", "<b>a</b>"],
        [Rich.italic("a"), "a", "_a_", "<i>a</i>"],
        [Rich.underline("a"), "a", "a", "<u>a</u>"],
        [Rich.strike("a"), "a", "~~a~~", "<s>a</s>"],
        [Rich.code("a"), "a", "`a`", "<code>a</code>"],
        [Rich.marked("a"), "a", "a", "<mark>a</mark>"],
        [Rich.subscript("a"), "a", "a", "<sub>a</sub>"],
        [Rich.superscript("a"), "a", "a", "<sup>a</sup>"],
        [Rich.spoiler("a"), "a", "||a||", '<span class="spoiler">a</span>'],
        [Rich.link("a", "https://a.b?c&d"), "a", "[a](https://a.b?c&d)", '<a href="https://a.b?c&amp;d">a</a>'],
        [Rich.email("a", "a@b.c"), "a", "a", '<a href="mailto:a@b.c">a</a>'],
        [Rich.phone("a", "123"), "a", "a", "a"],
        [Rich.anchor("a", "top"), "a", "a", '<a id="top">a</a>'],
        [new Api.TextMentionName({ text: Rich.text("a"), userId: id }), "a", "a", '<a href="tg://user?id=7">a</a>'],
        [Rich.math("x < 1"), "x < 1", "`x < 1`", "<code>x &lt; 1</code>"],
        [Rich.customEmoji(id, "<3"), "<3", "<3", "&lt;3"],
        [new Api.TextImage({ documentId: id, w: 1, h: 1 }), "", "", '<img data-document-id="7">'],
        [new Api.TextButton({ text: Rich.text("a"), type: url }), "a", "[a](https://a.b?c&d)", '<a class="button" href="https://a.b?c&amp;d">a</a>'],
        [Rich.text("a", Rich.bold("b", Rich.italic("c"))), "abc", "a**b_c_**", "a<b>b<i>c</i></b>"],
    ];
    for (const [text, ...expected] of looks) expect(looksOf(text)).toEqual(expected);
});

test("blocks are written in the way of each format", () => {
    const text = Rich.text("a");
    const button = new Api.PageButton({ text, type: url });
    const other = new Api.PageButton({ text, type: new Api.InlineButtonTypeCopy({ copyText: "x" }) });
    const forms: [Api.TypePageBlock, string, string, string][] = [
        [new Api.PageBlockTitle({ text }), "a", "# a", "<h1>a</h1>"],
        [new Api.PageBlockSubtitle({ text }), "a", "## a", "<h2>a</h2>"],
        [new Api.PageBlockHeader({ text }), "a", "### a", "<h3>a</h3>"],
        [new Api.PageBlockSubheader({ text }), "a", "#### a", "<h4>a</h4>"],
        [new Api.PageBlockHeading1({ text }), "a", "# a", "<h1>a</h1>"],
        [new Api.PageBlockHeading6({ text }), "a", "###### a", "<h6>a</h6>"],
        [new Api.PageBlockKicker({ text }), "a", "a", "<p>a</p>"],
        [new Api.PageBlockFooter({ text }), "a", "a", "<footer>a</footer>"],
        [new Api.PageBlockThinking({ text }), "a", "a", "a"],
        [new Api.PageBlockAuthorDate({ author: text, publishedDate: 1 }), "a", "a", "a"],
        [new Api.PageBlockDivider(), "———", "---", "<hr>"],
        [new Api.PageBlockAnchor({ name: "top" }), "", "", '<a id="top"></a>'],
        [new Api.PageBlockMath({ source: "x < 1" }), "x < 1", "```\nx < 1\n```", "<code>x &lt; 1</code>"],
        [new Api.PageBlockPullquote({ text: Rich.text("a\nb"), caption: Rich.text("c") }), "a\nb — c", "> a\n> b\n> — c", "<blockquote>a\nb<footer>c</footer></blockquote>"],
        [new Api.PageBlockBlockquoteBlocks({ blocks: [paragraph("a"), paragraph("b")], caption: Rich.text() }), "a\n\nb", "> a\n> \n> b", "<blockquote><p>a</p><p>b</p></blockquote>"],
        [new Api.PageBlockPhoto({ photoId: id, caption }), "[photo: caption — author]", "[photo: caption — author]", '<figure><img data-photo-id="7"><figcaption>caption — author</figcaption></figure>'],
        [new Api.PageBlockVideo({ videoId: id, caption: new Api.PageCaption({ text: Rich.text(), credit: Rich.text() }) }), "[video]", "[video]", '<figure><video data-document-id="7"></video></figure>'],
        [new Api.PageBlockAudio({ audioId: id, caption }), "[audio: caption — author]", "[audio: caption — author]", '<figure><audio data-document-id="7"></audio><figcaption>caption — author</figcaption></figure>'],
        [new Api.PageBlockAudio({ audioId: id, caption: new Api.PageCaption({ text: Rich.text(), credit: Rich.text() }) }), "[audio]", "[audio]", '<audio data-document-id="7"></audio>'],
        [new Api.PageBlockMath({ source: "```" }), "```", "````\n```\n````", "<code>```</code>"],
        [new Api.PageBlockCover({ cover: paragraph("a") }), "a", "a", "<p>a</p>"],
        [new Api.PageBlockCollage({ items: [paragraph("a")], caption }), "a\ncaption — author", "a\ncaption — author", "<div><p>a</p><figcaption>caption — author</figcaption></div>"],
        [new Api.PageBlockDetails({ open: true, title: Rich.text("t"), blocks: [paragraph("a")] }), "t\na", "t\na", "<details open><summary>t</summary><p>a</p></details>"],
        [new Api.PageBlockButtonRow({ buttons: [button, other] }), "a a", "[a](https://a.b?c&d) a", '<div class="buttons"><a class="button" href="https://a.b?c&amp;d">a</a><button>a</button></div>'],
        [new Api.PageBlockUnsupported(), "", "", ""],
    ];
    for (const [block, ...expected] of forms) expect(formsOf(block)).toEqual(expected);
});

test("lists have checkboxes and numbers of their own", () => {
    const text = Rich.text("a");
    const plain = new Api.PageBlockList({ items: [new Api.PageListItemText({ text, checkbox: true, checked: true }), new Api.PageListItemBlocks({ blocks: [paragraph("b")], checkbox: true })] });
    expect(formsOf(plain)).toEqual(["- [x] a\n- [ ] b", "- [x] a\n- [ ] b", "<ul><li>[x] a</li><li>[ ] <p>b</p></li></ul>"]);
    const ordered = new Api.PageBlockOrderedList({ items: [new Api.PageListOrderedItemText({ text, num: "iv" }), new Api.PageListOrderedItemText({ text })], start: 4 });
    expect(formsOf(ordered)).toEqual(["iv. a\n2. a", "iv. a\n2. a", '<ol start="4"><li>a</li><li>a</li></ol>']);
});

test("a table keeps its title, its header cells and its spans", () => {
    const cell = (text: string, options = {}) => new Api.PageTableCell({ text: Rich.text(text), ...options });
    const rows = [[cell("a", { header: true, colspan: 2 })], [cell("b", { rowspan: 3 }), new Api.PageTableCell({})]].map((cells) => new Api.PageTableRow({ cells }));
    const table = new Api.PageBlockTable({ title: Rich.text("t"), rows });
    expect(formsOf(table)).toEqual([
        "t\na\nb | ",
        "t\n| a |\n| --- |\n| b |  |",
        '<p>t</p><table><tr><th colspan="2">a</th></tr><tr><td rowspan="3">b</td><td></td></tr></table>',
    ]);
});
