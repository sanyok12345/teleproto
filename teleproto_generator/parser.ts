import { crc32 } from "../teleproto/platform/compression/crc32";

const CORE_TYPES = new Set([0xbc799737, 0x997275b5, 0x3fedd339, 0xc4b9f9bb, 0x56730bcc]);

const KEY_EXCHANGE_TYPES = new Set([
    ...[0x05162463, 0x83c95aec, 0xa9f55f95, 0x3c6a84d4, 0x56fddf88, 0xd0e8075c],
    ...[0xb5890dba, 0x6643b654, 0xd712e4be, 0xf5045f1f, 0x3072cfa1],
]);

const VECTOR_DEFINITION = "vector#1cb5c415";
const DEFINITION = /^([\w.]+)(?:#([0-9a-f]+))?(?:\s{?\w+:[\w<>#.?!]+}?)*\s=\s([\w<>#.?]+);$/i;
const ARG = /({)?(\w+):([\w<>#.?!]+)/g;

export interface ArgConfig {
    isVector: boolean;
    isFlag: boolean;
    skipConstructorId: boolean;
    flagName: string | null;
    flagIndex: number;
    flagIndicator: boolean;
    type: string | null;
    useVectorId: boolean | null;
}

export interface TlDefinition {
    name: string;
    constructorId: number;
    argsConfig: Record<string, ArgConfig>;
    subclassOfId: number;
    result: string;
    isFunction: boolean;
    namespace?: string;
}

export function parseTl(content: string): TlDefinition[] {
    const definitions: TlDefinition[] = [];
    let isFunction = false;
    for (const text of content.split("\n")) {
        const line = text.replace(/\/\/.*/, "").trim();
        const section = /---(\w+)---/.exec(line)?.[1];
        if (section) isFunction = section === "functions";
        if (!line || section || line.startsWith(VECTOR_DEFINITION)) continue;
        const definition = parseDefinition(line, isFunction);
        if (!CORE_TYPES.has(definition.constructorId)) definitions.push(definition);
    }
    return definitions;
}

function parseDefinition(line: string, isFunction: boolean): TlDefinition {
    const match = DEFINITION.exec(line);
    if (!match) throw new Error(`Cannot parse TLObject ${line}`);
    const [, fullName, id, result] = match;
    const constructorId = id ? Number.parseInt(id, 16) : crc32(`${fullName} = ${result}`);
    const [name, namespace] = fullName.split(".").reverse();
    return {
        name: pascalCase(name),
        constructorId,
        argsConfig: parseArgs(line, KEY_EXCHANGE_TYPES.has(constructorId)),
        subclassOfId: crc32(result),
        result,
        isFunction,
        ...(namespace && { namespace }),
    };
}

function parseArgs(line: string, isKeyExchange: boolean): Record<string, ArgConfig> {
    const args: Record<string, ArgConfig> = {};
    for (const [, brace, name, type] of line.matchAll(ARG)) {
        if (brace) continue;
        const arg = parseArg(type);
        if (isKeyExchange && arg.type === "string") arg.type = "bytes";
        args[camelCase(name)] = arg;
    }
    return args;
}

function parseArg(declared: string): ArgConfig {
    const flagIndicator = declared === "#";
    const [, flagName = null, flagIndex = -1, fullType] = /^!?(?:(flags\d*)\.(\d+)\?)?(.+)$/.exec(declared)!;
    const item = /vector<([\w.]+)>/i.exec(fullType)?.[1];
    const type = item ?? fullType;
    const shortType = type.split(".").pop()!;
    return {
        isVector: item !== undefined,
        isFlag: flagName !== null,
        skipConstructorId: !flagIndicator && /^[a-z]/.test(shortType),
        flagName,
        flagIndex: Number(flagIndex),
        flagIndicator,
        type: flagIndicator ? null : type === "future_salt" ? "FutureSalt" : type,
        useVectorId: item === undefined ? null : fullType.startsWith("V"),
    };
}

function camelCase(name: string): string {
    return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function pascalCase(name: string): string {
    return name.replace(/(?:^|_)([a-z])/g, (_, letter: string) => letter.toUpperCase()).replace(/_/g, "");
}
