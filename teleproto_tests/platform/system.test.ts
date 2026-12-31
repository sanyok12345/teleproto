import os from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import * as browser from "../../teleproto/platform/system/browser";
import * as node from "../../teleproto/platform/system/node";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

test("a server tells its system as the operating system names it", () => {
    vi.spyOn(os, "platform").mockReturnValueOnce("darwin").mockReturnValueOnce("win32");
    expect([node.isDarwin(), node.isDarwin()]).toEqual([true, false]);
    expect([node.deviceModel(), node.systemVersion()]).toEqual([os.type(), os.release()]);
});

test("a page tells what its browser says about itself, or nothing", () => {
    const described = () => [browser.deviceModel(), browser.systemVersion(), browser.isDarwin()];
    vi.stubGlobal("navigator", { userAgent: "Browser/1.0", platform: "MacIntel", userAgentData: { platform: "macOS" } });
    expect(described()).toEqual(["Browser/1.0", "macOS", false]);
    vi.stubGlobal("navigator", { userAgent: "Browser/1.0", platform: "MacIntel" });
    expect(described()).toEqual(["Browser/1.0", "MacIntel", false]);
    vi.stubGlobal("navigator", undefined);
    expect(described()).toEqual(["", "", false]);
});
