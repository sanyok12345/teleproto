import { expect, test } from "vitest";
import { existsSync } from "node:fs";
import paths from "../../teleproto/compat/paths.json";

test("every import path of an earlier version leads to a module", () => {
    expect(Object.values(paths).filter((path) => !existsSync(`teleproto/${path}.ts`))).toEqual([]);
});
