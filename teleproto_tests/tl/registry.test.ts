import { expect, test, vi } from "vitest";

test.each(["reader", "registry", "custom"])("initializes the TL API when importing %s first", async (first) => {
    vi.resetModules();
    if (first === "reader") await import("../../teleproto/compat/extensions/BinaryReader.js");
    if (first === "registry") await import("../../teleproto/tl/runtime/Registry.js");
    if (first === "custom") await import("../../teleproto/tl/custom/index.js");
    const { Api, tlobjects, LAYER } = await import("../../teleproto/tl/index.js");
    const { registry } = await import("../../teleproto/tl/runtime/Registry.js");
    const { BinaryReader } = await import("../../teleproto/compat/extensions/BinaryReader.js");
    const { ChatGetter } = await import("../../teleproto/tl/custom/index.js");
    expect(LAYER).toBeGreaterThan(0);
    expect(registry.api).toBe(Api);
    expect(tlobjects[Api.MessageEmpty.CONSTRUCTOR_ID]).toBe(Api.MessageEmpty);
    expect(registry.byFullName("messages.SendMessage")).toBe(Api.messages.SendMessage);
    const result = new BinaryReader(new Api.MessageEmpty({ id: 42 }).getBytes()).tgReadObject();
    expect(result).toBeInstanceOf(ChatGetter);
    expect(result.id).toBe(42);
});
