import { expect, test, vi } from "vitest";
import { codePointAt, skipForward } from "../../teleproto/formatting/detect/characters";

test("half an emoji at the end of a text does not lead a search past the end", () => {
    const codePointAt = vi.spyOn(String.prototype, "codePointAt").mockReturnValue(0x1f469);
    const end = skipForward("a\ud83d", 1, () => true);
    codePointAt.mockRestore();
    expect(end).toBe(2);
});

test("a code point is read as before, also at and behind the end of a text", () => {
    const text = "a\u{1f469}b\ud83d";
    expect([0, 1, 2, 3, 4, 5].map((index) => codePointAt(text, index))).toEqual([0x61, 0x1f469, 0xdc69, 0x62, 0xd83d, 0]);
});
