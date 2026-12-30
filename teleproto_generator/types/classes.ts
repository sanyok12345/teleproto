import type { TlDefinition } from "../parser";
import { argNamesOf, isOptional, resultType, upperFirst, valueType } from "./names";

export interface TlType {
    namespace?: string;
    name: string;
    constructors: string[];
}

type ClassKind = "constructor" | "request";

const WRITTEN_BY_HAND = new Set(["Message", "MessageService"]);

export function renderTypes(types: TlType[], indent: string): string {
    return types
        .map(({ name, constructors }) => `${constructors.length ? "" : "// "}export type Type${upperFirst(name)} = ${constructors.join(" | ")};`)
        .join(`\n${indent}`);
}

export function renderConstructors(definitions: TlDefinition[], indent: string): string {
    return definitions.map((definition) => renderConstructor(definition, indent)).join(`\n${indent}`);
}

export function renderRequests(definitions: TlDefinition[], indent: string): string {
    return definitions.map((definition) => renderRequest(definition, indent)).join(`\n${indent}`);
}

function renderConstructor(definition: TlDefinition, indent: string): string {
    if (WRITTEN_BY_HAND.has(definition.name)) return renderClass(definition, "CustomMessage", "request", indent);
    const fields = renderFields(definition, indent);
    const args = fields === undefined ? "void" : inBraces(fields, indent);
    return renderClass(definition, `VirtualClass<${args}>`, "constructor", indent, fields);
}

function renderRequest(definition: TlDefinition, indent: string): string {
    const fields = renderFields(definition, indent);
    const args = fields === undefined ? "void" : `Partial<${inBraces(fields, indent)}>`;
    return renderClass(definition, `Request<${args}, ${resultType(definition.result)}>`, "request", indent, fields);
}

function renderFields(definition: TlDefinition, indent: string): string | undefined {
    const { argsConfig } = definition;
    if (!Object.keys(argsConfig).length) return undefined;
    const fields = argNamesOf(definition).map((name) => {
        const { type, isVector, skipConstructorId } = argsConfig[name];
        const mark = isOptional(name, argsConfig[name]) ? "?" : "";
        return `${name}${mark}: ${valueType(type || "unknown", isVector, !skipConstructorId)};`;
    });
    return fields.join(`\n${indent}  `);
}

function inBraces(fields: string, indent: string): string {
    return `{\n${indent}  ${fields}\n${indent}}`;
}

function renderClass(definition: TlDefinition, base: string, kind: ClassKind, indent: string, fields?: string): string {
    const { namespace, constructorId, subclassOfId } = definition;
    const name = upperFirst(definition.name);
    const lines = [
        `export class ${name} extends ${base} {`,
        `CONSTRUCTOR_ID: ${constructorId};`,
        `SUBCLASS_OF_ID: ${subclassOfId};`,
        `classType: "${kind}";`,
        `className: "${namespace ? `${namespace.toLowerCase()}.` : ""}${name}";`,
        `static fromReader(reader: Reader): ${name};`,
    ];
    const end = fields === undefined ? "}" : `${indent}  ${fields}\n${indent}}`;
    return `${lines.join(`\n${indent}`)}\n${end}`;
}
