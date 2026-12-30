import type { TlDefinition } from "../parser";

const PLAIN_TYPES = new Set(["Bool", "X", "Type"]);

export const upperFirst = (text: string) => text[0].toUpperCase() + text.slice(1);

export const lowerFirst = (text: string) => text[0].toLowerCase() + text.slice(1);

export function groupByNamespace<T extends { namespace?: string }>(items: T[]): Record<string, T[]> {
    const groups: Record<string, T[]> = {};
    for (const item of items) (groups[item.namespace || "_"] ??= []).push(item);
    return groups;
}

export function argNamesOf({ argsConfig }: TlDefinition): string[] {
    return Object.keys(argsConfig).filter((name) => !argsConfig[name].flagIndicator);
}

export function isOptional(argName: string, { type, isFlag, isVector }: TlDefinition["argsConfig"][string]): boolean {
    return isFlag || (argName === "randomId" && type === "long" && !isVector);
}

export function typeName(type: string): string {
    return type.includes(".") ? type.replace(".", ".Type") : `Api.Type${type}`;
}

export function valueType(type: string, isVector: boolean, isTlType: boolean): string {
    const isPlain = PLAIN_TYPES.has(type) || !isTlType;
    const single = type === "true" ? "boolean" : isPlain ? type : typeName(type);
    return isVector ? `${single}[]` : single;
}

export function resultType(result: string): string {
    const item = /[Vv]ector<([\w.]+)>/.exec(result)?.[1];
    const type = item ?? result;
    return valueType(type, item !== undefined, /^[A-Z]/.test(type) || type.includes("."));
}

export function methodKeyOf({ namespace, name }: TlDefinition): string {
    return namespace ? `${namespace}.${lowerFirst(name)}` : lowerFirst(name);
}

export function methodPrefixOf({ namespace, name }: TlDefinition): string {
    return namespace ? upperFirst(namespace) + upperFirst(name) : upperFirst(name);
}
