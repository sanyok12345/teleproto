import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

const SOURCES = join(__dirname, "../../teleproto");
const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };

function importsOf(file: string): string[] {
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions });
    const paths = ts.preProcessFile(outputText).importedFiles.map(({ fileName }) => join(dirname(file), fileName));
    return paths.flatMap((path) => [path + ".ts", join(path, "index.ts")].filter(existsSync));
}

test("the classes of the API load without Utils, which would pass on functions that are not there yet", () => {
    const loaded = new Set([join(SOURCES, "tl/runtime/Registry.ts")]);
    for (const file of loaded) for (const needed of importsOf(file)) loaded.add(needed);
    expect(loaded).toContain(join(SOURCES, "peers/peerIds.ts"));
    expect(loaded).not.toContain(join(SOURCES, "Utils.ts"));
});
