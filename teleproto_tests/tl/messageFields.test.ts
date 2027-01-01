import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, test } from "vitest";
import { parseTl } from "../../teleproto_generator/parser";

function membersOf(file: string, className: string): string[] {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const declaration = source.statements.filter(ts.isClassDeclaration).find(({ name }) => name?.text === className);
    return declaration!.members.flatMap(({ name }) => (name && ts.isIdentifier(name) ? name.text : []));
}

test("every field a message has in the schema has a type", () => {
    const definitions = parseTl(readFileSync("teleproto_generator/static/tl/api.tl", "utf8"));
    const messages = definitions.filter(({ name }) => name === "Message" || name === "MessageService");
    const fields = messages.flatMap(({ argsConfig }) => Object.keys(argsConfig).filter((field) => !argsConfig[field].flagIndicator));
    const typed = new Set(membersOf("teleproto/tl/custom/message.ts", "CustomMessage"));
    expect(messages).toHaveLength(2);
    expect(fields.filter((field) => !typed.has(field))).toEqual([]);
});
