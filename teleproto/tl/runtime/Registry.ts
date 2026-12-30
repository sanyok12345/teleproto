import bigInt = require("big-integer");
import * as compiledSchema from "../generated/schema";
import { coreObjects } from "../core";
import type { BareReader } from "./fieldCodec";
import { defineClass, type ClassContext, type Fields, type TlBaseClass, type TlClass } from "./defineClass";
import { tlBases } from "./bases";
import { apiTree } from "./apiTree";
import { decodeDefinition, definitionName, isRequest, splitName, type CompactSchema } from "./schema";
import { Buffer } from "../../platform";

type ApiTree = Record<string, unknown>;

function lowerFirst(value: string): string {
    return value ? value[0].toLowerCase() + value.slice(1) : value;
}

function isRawObject(value: unknown): value is Fields & { _?: string } {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    return !bigInt.isInstance(value) && !Buffer.isBuffer(value) && typeof (value as Fields).getBytes !== "function";
}

export class Registry implements ClassContext {
    private readonly classes: (TlClass | undefined)[];
    private readonly byId = new Map<number, number>();
    private readonly readers = new Map<number, BareReader>();
    private readonly byName = new Map<string, number>();
    private readonly byTag = new Map<string, number>();
    private readonly byResult = new Map<string, number[]>();

    constructor(
        private readonly schema: CompactSchema,
        private readonly bases: Record<string, () => TlBaseClass> = {},
        readonly api: ApiTree = {}
    ) {
        this.classes = new Array(schema.definitions.length);
        schema.definitions.forEach(([, constructorId, , result], index) => {
            const fullName = definitionName(schema, index);
            const { namespace, name } = splitName(fullName);
            this.byId.set(constructorId >>> 0, index);
            this.byName.set(fullName, index);
            this.byTag.set(namespace ? `${namespace}.${lowerFirst(name)}` : lowerFirst(name), index);
            const resultName = schema.strings[result];
            const same = this.byResult.get(resultName);
            if (same) same.push(index);
            else this.byResult.set(resultName, [index]);
            Object.defineProperty(this.namespaceOf(namespace), name, {
                configurable: true,
                enumerable: true,
                get: () => this.classAt(index),
            });
        });
    }

    get layer(): number {
        return this.schema.layer;
    }

    get constructorIds(): number[] {
        return [...this.byId.keys()];
    }

    classById(constructorId: number): TlClass | undefined {
        const index = this.byId.get(constructorId >>> 0);
        return index === undefined ? undefined : this.classAt(index);
    }

    readerFor(constructorId: number): BareReader | undefined {
        const known = this.readers.get(constructorId);
        if (known) return known;
        const reader = this.classById(constructorId) ?? coreObjects.get(constructorId >>> 0);
        if (reader) this.readers.set(constructorId, reader);
        return reader;
    }

    byFullName(name: string): TlClass | undefined {
        const index = this.byName.get(name);
        return index === undefined ? undefined : this.classAt(index);
    }

    bareType(name: string): TlClass | undefined {
        return this.byFullName(name);
    }

    isTlType(type: string): boolean {
        return this.byResult.has(type);
    }

    coerce(value: unknown, expectedType: string | null): unknown {
        if (!isRawObject(value)) return value;
        const index = value._ ? this.indexByTag(value._) : this.onlyIndexOf(expectedType);
        return index === undefined ? value : new (this.classAt(index))(value);
    }

    private indexByTag(tag: string): number {
        const index = this.byTag.get(tag);
        if (index === undefined) throw new Error(`Unknown TL "_" tag: ${JSON.stringify(tag)}`);
        return index;
    }

    private onlyIndexOf(type: string | null): number | undefined {
        const candidates = (this.byResult.get(type ?? "") ?? []).filter((index) => !isRequest(this.schema, index));
        if (candidates.length <= 1) return candidates[0];
        const names = candidates.map((index) => definitionName(this.schema, index)).join(", ");
        throw new Error(`Ambiguous type "${type}" — add "_" to pick a constructor (one of: ${names})`);
    }

    private namespaceOf(namespace: string | undefined): ApiTree {
        return namespace ? ((this.api[namespace] ??= {}) as ApiTree) : this.api;
    }

    private classAt(index: number): TlClass {
        let cls = this.classes[index];
        if (cls) return cls;
        const def = decodeDefinition(this.schema, index);
        cls = defineClass(this, def, this.bases[def.fullName]?.());
        this.classes[index] = cls;
        Object.defineProperty(this.namespaceOf(def.namespace), def.name, {
            configurable: true,
            enumerable: true,
            writable: true,
            value: cls,
        });
        return cls;
    }
}

export const registry = new Registry(compiledSchema as CompactSchema, tlBases, apiTree);

export const LAYER = registry.layer;

function classByKey(key: string | symbol): TlClass | undefined {
    return typeof key === "string" && /^\d+$/.test(key) ? registry.classById(Number(key)) : undefined;
}

export const tlobjects = new Proxy({} as Record<number, TlClass>, {
    get: (_target, key) => classByKey(key),
    has: (_target, key) => !!classByKey(key),
    ownKeys: () => registry.constructorIds.map(String),
    getOwnPropertyDescriptor(_target, key) {
        const value = classByKey(key);
        return value && { value, enumerable: true, configurable: true, writable: false };
    },
});
