import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("a program with the types of version 1.237 compiles", () => {
    const { config } = ts.readConfigFile(`${root}tsconfig.json`, ts.sys.readFile);
    const paths = { "#platform/*": ["./teleproto/platform/*/node.ts"] };
    const compilerOptions = { ...config.compilerOptions, rootDir: ".", declaration: false, emitDeclarationOnly: false, noEmit: true, paths };
    const files = ["teleproto_tests/compat/program.ts"];
    const { fileNames, options } = ts.parseJsonConfigFileContent({ compilerOptions, files }, ts.sys, root);
    const faults = ts.getPreEmitDiagnostics(ts.createProgram(fileNames, options));
    expect(faults.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"))).toEqual([]);
}, 60_000);
