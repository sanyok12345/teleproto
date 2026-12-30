import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { encodeSchema } from "./encodeSchema";
import { errorClassName } from "./errorClasses";
import { parseTl, type TlDefinition } from "./parser";
import type { TlType } from "./types/classes";
import type { DocsMap, ErrorMeta } from "./types/facade";
import { renderApiTypes } from "./types/template";

interface KnownErrors {
    errors: Record<string, Record<string, string[]>>;
    descriptions: Record<string, string>;
    user_only: string[];
    bot_only: string[];
    business_supported: string[];
}

const PEER_TYPES = new Set([
    ...["InputPeer", "Peer", "InputUser", "User", "UserFull", "Chat", "ChatFull"],
    ...["InputChannel", "InputDialogPeer", "InputNotifyPeer"],
]);

const readStatic = (file: string) => readFileSync(resolve(__dirname, "static", file), "utf8");

const writeGenerated = (file: string, content: string) => writeFileSync(resolve(__dirname, "../teleproto/tl/generated", file), content);

function readErrors(): ErrorMeta {
    const known: KnownErrors = JSON.parse(readStatic("errors/errors.json"));
    const byMethod: ErrorMeta["byMethod"] = {};
    for (const [error, methods] of Object.values(known.errors).flatMap(Object.entries<string[]>)) {
        const cls = errorClassName(error);
        const desc = (known.descriptions[error] || error).replace(/\s+/g, " ").replace(/\*\//g, "*\\/").trim();
        for (const method of methods) {
            const listed = (byMethod[method] ??= []);
            if (!listed.some((other) => other.cls === cls)) listed.push({ cls, desc });
        }
    }
    return {
        byMethod,
        userOnly: new Set(known.user_only),
        botOnly: new Set(known.bot_only),
        business: new Set(known.business_supported),
    };
}

function readDocs(): DocsMap {
    const file = "docs/methods.json";
    return existsSync(resolve(__dirname, "static", file)) ? JSON.parse(readStatic(file)) : {};
}

function typesOf(constructors: TlDefinition[]): TlType[] {
    const types = new Map<string, TlType>();
    for (const { result, namespace, name } of constructors) {
        const [ownName, ownNamespace] = result.split(".").reverse();
        const type = types.get(result) ?? { namespace: ownNamespace, name: ownName, constructors: [] };
        type.constructors.push(namespace ? `${namespace}.${name}` : name);
        types.set(result, type);
    }
    return [...types.values()];
}

function withFriendlyArgs(method: TlDefinition): TlDefinition {
    const argsConfig = { ...method.argsConfig };
    for (const [name, arg] of Object.entries(argsConfig)) {
        const isMessageId = !!arg.type && arg.type !== "long" && name.toLowerCase().includes("msgid");
        if (PEER_TYPES.has(arg.type ?? "")) argsConfig[name] = { ...arg, type: "EntityLike" };
        else if (isMessageId) argsConfig[name] = { ...arg, type: "MessageIDLike" };
    }
    return { ...method, argsConfig };
}

function main(): void {
    const api = readStatic("tl/api.tl");
    const layer = Number(/^\/\/ LAYER (\d+)/m.exec(api)?.[1]);
    if (!layer) throw new Error("api.tl has no // LAYER line");
    const definitions = [...parseTl(api), ...parseTl(readStatic("tl/schema.tl"))];
    const constructors = definitions.filter(({ isFunction }) => !isFunction);
    const functions = definitions.filter(({ isFunction }) => isFunction);

    const schema = JSON.stringify(JSON.stringify(encodeSchema(layer, definitions)));
    writeGenerated("schema.js", `export const { layer, strings, definitions } = JSON.parse(${schema});\n`);
    writeGenerated("api.js", 'export { apiTree as Api } from "../runtime/apiTree";\nimport "../runtime/Registry";\n');
    writeGenerated(
        "api.d.ts",
        renderApiTypes({
            types: typesOf(constructors),
            constructors,
            functions: functions.map(withFriendlyArgs),
            facadeFunctions: functions,
            errorMeta: readErrors(),
            docs: readDocs(),
        })
    );
}

main();
