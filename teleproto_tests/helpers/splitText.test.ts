import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { splitText } from "../../teleproto/Utils";

const texts = (text: string, limit: number) => splitText(text, [], limit).map(([part]) => part);

test("a long text is cut after a line or a word", () => {
    expect(texts("first line\nsecond line", 15)).toEqual(["first line\n", "second line"]);
    expect(texts("one two three four", 10)).toEqual(["one two ", "three four"]);
    expect(texts("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
});

test.each([" ", "\n"])("no part is longer than the limit when %j follows right after it", (separator) => {
    expect(texts(`abcd${separator}efgh`, 4)).toEqual(["abcd", `${separator}efg`, "h"]);
    expect(texts(`a${separator}bcdefg${separator}h`, 8)).toEqual([`a${separator}bcdefg`, `${separator}h`]);
});

test.each(["\u{1f600}", "\u{1f44d}\u{1f3fd}", "\u{1f1fa}\u{1f1e6}", "\u{1f469}\u200d\u{1f469}\u200d\u{1f467}", "e\u0301"])("%s is never cut in two", (symbol) => {
    for (let before = 0; before < 12; before++) {
        const text = "a".repeat(before) + symbol.repeat(9);
        const parts = texts(text, 12);
        expect(parts.join("")).toBe(text);
        for (const part of parts) {
            expect(part.length).toBeLessThanOrEqual(12);
            expect(part.replaceAll(symbol, "")).toMatch(/^a*$/);
        }
    }
});

test("a custom emoji stays whole and the style around it goes on in the next part", () => {
    const symbol = "\u{1f44d}\u{1f3fd}";
    const emoji = (offset: number) => new Api.MessageEntityCustomEmoji({ offset, length: symbol.length, documentId: bigInt(5) });
    const bold = new Api.MessageEntityBold({ offset: 0, length: 12 });
    expect(splitText(symbol.repeat(3), [bold, emoji(0), emoji(4), emoji(8)], 10)).toEqual([
        [symbol.repeat(2), [new Api.MessageEntityBold({ offset: 0, length: 8 }), emoji(0), emoji(4)]],
        [symbol, [new Api.MessageEntityBold({ offset: 0, length: 4 }), emoji(0)]],
    ]);
});

test("a symbol longer than the limit does not stop the split", () => {
    const text = "e" + "\u0301".repeat(9);
    expect(texts(text, 4)).toEqual([text.slice(0, 4), text.slice(4, 8), text.slice(8)]);
});
