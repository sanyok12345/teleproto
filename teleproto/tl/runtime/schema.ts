export const FIELD_VECTOR = 1;
export const FIELD_FLAG = 2;
export const FIELD_BARE = 4;
export const FIELD_FLAGS_INDICATOR = 8;
export const FIELD_VECTOR_ID = 16;

export type CompactField = [name: number, type: number, bits: number, flagField?: number, flagBit?: number];

export type CompactDefinition = [
    fullName: number,
    constructorId: number,
    subclassOfId: number,
    result: number,
    isFunction: 0 | 1,
    fields?: CompactField[],
];

export interface CompactSchema {
    layer: number;
    strings: string[];
    definitions: CompactDefinition[];
}

export interface FieldDef {
    name: string;
    type: string | null;
    isVector: boolean;
    isFlag: boolean;
    bare: boolean;
    isFlagsIndicator: boolean;
    useVectorId: boolean;
    flagField: number;
    flagBit: number;
}

export interface ClassDef {
    name: string;
    namespace?: string;
    fullName: string;
    constructorId: number;
    subclassOfId: number;
    result: string;
    isFunction: boolean;
    fields: FieldDef[];
}

export function definitionName(schema: CompactSchema, index: number): string {
    return schema.strings[schema.definitions[index][0]];
}

export function isRequest(schema: CompactSchema, index: number): boolean {
    return schema.definitions[index][4] === 1;
}

export function splitName(fullName: string): { namespace?: string; name: string } {
    const dot = fullName.indexOf(".");
    return dot < 0 ? { name: fullName } : { namespace: fullName.slice(0, dot), name: fullName.slice(dot + 1) };
}

export function decodeDefinition(schema: CompactSchema, index: number): ClassDef {
    const [, constructorId, subclassOfId, result, isFunction, fields = []] = schema.definitions[index];
    const fullName = definitionName(schema, index);
    return {
        ...splitName(fullName),
        fullName,
        constructorId,
        subclassOfId,
        result: schema.strings[result],
        isFunction: isFunction === 1,
        fields: fields.map(([name, type, bits, flagField = -1, flagBit = -1]) => ({
            name: schema.strings[name],
            type: type < 0 ? null : schema.strings[type],
            isVector: (bits & FIELD_VECTOR) !== 0,
            isFlag: (bits & FIELD_FLAG) !== 0,
            bare: (bits & FIELD_BARE) !== 0,
            isFlagsIndicator: (bits & FIELD_FLAGS_INDICATOR) !== 0,
            useVectorId: (bits & FIELD_VECTOR_ID) !== 0,
            flagField,
            flagBit,
        })),
    };
}
