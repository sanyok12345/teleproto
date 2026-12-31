import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const source = new URL("../../teleproto/", import.meta.url);
const paths: Record<string, string> = JSON.parse(readFileSync(new URL("compat/paths.json", source), "utf8"));

test("every import path of earlier versions leads to a file", () => {
    expect(Object.keys(paths).length).toBeGreaterThan(70);
    expect(Object.values(paths).filter((path) => !existsSync(new URL(`${path}.ts`, source)))).toEqual([]);
});
