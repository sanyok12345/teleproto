import { expect, test, vi } from "vitest";
import { skipForward } from "../../teleproto/formatting/detect/characters";

test("half an emoji at the end of a text does not lead a search past the end", () => {
    const codePointAt = vi.spyOn(String.prototype, "codePointAt").mockReturnValue(0x1f469);
    const end = skipForward("a\ud83d", 1, () => true);
    codePointAt.mockRestore();
    expect(end).toBe(2);
});
