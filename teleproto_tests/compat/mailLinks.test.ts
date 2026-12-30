import { expect, test } from "vitest";
import { Api } from "../../teleproto/tl";
import { HTMLParser } from "../../teleproto/compat/extensions/html";
import { MarkdownParser } from "../../teleproto/compat/extensions/markdown";
import { MarkdownV2Parser } from "../../teleproto/compat/extensions/markdownv2";

const address = (offset: number, length: number) => new Api.MessageEntityEmail({ offset, length });

test.each([
    ["HTML", HTMLParser],
    ["MarkdownV2", MarkdownV2Parser],
])("a mail address stays one when a message is written in %s and read again", (_, parser) => {
    const text = "Write to Me@Example.com now";
    expect(parser.parse(parser.unparse(text, [address(9, 14)]))).toEqual([text, [address(9, 14)]]);
});

test("only a link from an address to itself is an address", () => {
    expect(MarkdownParser.parse("[a@b.co](mailto:a@b.co)")).toEqual(["a@b.co", [address(0, 6)]]);
    const links = (html: string) => HTMLParser.parse(html)[1].map((entity) => (entity as Api.MessageEntityTextUrl).url);
    expect(links('<a href="mailto:a@b.co">Write</a> <a href="https://b.co">b.co</a>')).toEqual(["http://mailto:a@b.co/", "https://b.co/"]);
});
