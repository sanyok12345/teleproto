import type { TlDefinition } from "./parser";
import {
    FIELD_BARE,
    FIELD_FLAG,
    FIELD_FLAGS_INDICATOR,
    FIELD_VECTOR,
    FIELD_VECTOR_ID,
    type CompactDefinition,
    type CompactField,
    type CompactSchema,
} from "../teleproto/tl/runtime/schema";

type Arg = TlDefinition["argsConfig"][string];

class StringTable {
    readonly strings: string[] = [];
    private readonly indexes = new Map<string, number>();

    indexOf(text: string): number {
        let index = this.indexes.get(text);
        if (index === undefined) {
            index = this.strings.push(text) - 1;
            this.indexes.set(text, index);
        }
        return index;
    }
}

export function encodeSchema(layer: number, definitions: TlDefinition[]): CompactSchema {
    const table = new StringTable();
    const encoded = definitions.map((definition) => encodeDefinition(definition, table));
    return { layer, strings: table.strings, definitions: encoded };
}

function encodeDefinition(definition: TlDefinition, table: StringTable): CompactDefinition {
    const { namespace, name, constructorId, subclassOfId, result, isFunction, argsConfig } = definition;
    const names = Object.keys(argsConfig);
    const fields = names.map((field) => encodeField(field, argsConfig[field], names, table));
    const fullName = table.indexOf(namespace ? `${namespace}.${name}` : name);
    const row: CompactDefinition = [fullName, constructorId, subclassOfId, table.indexOf(result), isFunction ? 1 : 0];
    if (fields.length) row.push(fields);
    return row;
}

function encodeField(name: string, arg: Arg, names: string[], table: StringTable): CompactField {
    const field: CompactField = [table.indexOf(name), arg.type === null ? -1 : table.indexOf(arg.type), fieldBits(arg)];
    if (arg.isFlag) field.push(names.indexOf(arg.flagName!), arg.flagIndex);
    return field;
}

function fieldBits(arg: Arg): number {
    return (
        (arg.isVector ? FIELD_VECTOR : 0) |
        (arg.isFlag ? FIELD_FLAG : 0) |
        (arg.skipConstructorId ? FIELD_BARE : 0) |
        (arg.flagIndicator ? FIELD_FLAGS_INDICATOR : 0) |
        (arg.useVectorId ? FIELD_VECTOR_ID : 0)
    );
}
