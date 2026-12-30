import { expect, test } from "vitest";
import { Api, Rich } from "../../teleproto";

const paragraph = (...parts: Parameters<typeof Rich.text>) => new Api.PageBlockParagraph({ text: Rich.text(...parts) });
const item = (text: string) => new Api.PageListItemText({ text: Rich.text(text) });

test("code keeps its characters, text around it is escaped", () => {
    expect(Rich.toMarkdown([paragraph("a_b ", Rich.code("npm_config *x* [1]"), " ", Rich.math("x_1 * 2"))])).toBe("a\\_b `npm_config *x* [1]` `x_1 * 2`");
    expect(Rich.toMarkdown([paragraph(Rich.code("a `b` c"))])).toBe("`` a `b` c ``");
    expect(Rich.toHtml([paragraph(Rich.code("a_b < c"))])).toBe("<p><code>a_b &lt; c</code></p>");
    expect(Rich.toPlainText([paragraph(Rich.code("a_b"))])).toBe("a_b");
});

test("a code block can contain a code block", () => {
    const block = (text: string) => new Api.PageBlockPreformatted({ text: Rich.text(text), language: "md" });
    expect(Rich.toMarkdown([block("let a")])).toBe("```md\nlet a\n```");
    expect(Rich.toMarkdown([block("```\nlet a\n```")])).toBe("````md\n```\nlet a\n```\n````");
});

test("a list inside a list stays inside", () => {
    const inner = new Api.PageBlockList({ items: [item("one"), item("two")] });
    const outer = new Api.PageBlockOrderedList({
        items: [
            new Api.PageListOrderedItemBlocks({ blocks: [paragraph("first"), inner] }),
            new Api.PageListOrderedItemText({ text: Rich.text("second") }),
        ],
    });
    expect(Rich.toMarkdown([outer])).toBe("1. first\n\n   - one\n   - two\n2. second");
});

test("a table cell stays in its row and column", () => {
    const cell = (text: Api.TypeRichText) => new Api.PageTableCell({ text });
    const rows = [[cell(Rich.text("a|b")), cell(Rich.text("c"))], [cell(Rich.text("1\n2")), cell(Rich.code("x|y"))]];
    const table = new Api.PageBlockTable({ title: Rich.text(), rows: rows.map((cells) => new Api.PageTableRow({ cells })) });
    expect(Rich.toMarkdown([table])).toBe("| a\\|b | c |\n| --- | --- |\n| 1 2 | `x\\|y` |");
});
