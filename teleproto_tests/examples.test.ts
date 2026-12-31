import ts from "typescript";
import { expect, test } from "vitest";
import { root, typeErrors } from "./typeErrors";

test.each(["teleproto_examples", "teleproto_examples/browser"])("the programs in %s compile", (folder) => {
    const path = `${root}${folder}/tsconfig.json`;
    const { config } = ts.readConfigFile(path, ts.sys.readFile);
    expect(typeErrors(ts.parseJsonConfigFileContent(config, ts.sys, `${root}${folder}`, undefined, path))).toEqual([]);
}, 60_000);
