import ts from "typescript";
import { expect, test } from "vitest";
import { root, typeErrors } from "../typeErrors";

test("a program with the types of version 1.237 compiles", () => {
    const { config } = ts.readConfigFile(`${root}tsconfig.json`, ts.sys.readFile);
    const paths = { "#platform/*": ["./teleproto/platform/*/node.ts"] };
    const compilerOptions = { ...config.compilerOptions, rootDir: ".", declaration: false, emitDeclarationOnly: false, noEmit: true, paths };
    const files = ["teleproto_tests/compat/program.ts"];
    expect(typeErrors(ts.parseJsonConfigFileContent({ compilerOptions, files }, ts.sys, root))).toEqual([]);
}, 60_000);
