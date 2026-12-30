import { generateRandomLong } from "../../Helpers";
import { Writer } from "../binary/Writer";
import type { Reader } from "../binary/Reader";
import {
    compileFieldsCopier,
    compileFieldsReader,
    fieldsWriter,
    normalizeField,
    readVector,
    type CodecContext,
    type FieldsCopier,
    type FieldsReader,
} from "./fieldCodec";
import { resolveFields, type TlClient, type TlUtils } from "./inputCasts";
import type { ClassDef, FieldDef } from "./schema";
import { Buffer } from "../../platform";

const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom");

export type Fields = Record<string, unknown>;

export interface TlObject extends Fields {
    _write(writer: Writer, boxed?: boolean): void;
    _coerceArgs(): void;
    init(args: Fields): void;
}

export interface TlClass {
    new(args?: Fields): TlObject;
    readonly CONSTRUCTOR_ID: number;
    readonly SUBCLASS_OF_ID: number;
    readonly className: string;
    readonly classType: "constructor" | "request";
    readonly hasParameters: boolean;
    fromReader(reader: Reader): TlObject;
}

export type TlBaseClass = (new (args: Fields) => object) & { readonly READ_FIELDS?: readonly string[] };

export interface ClassContext extends CodecContext {
    isTlType(type: string): boolean;
}

class TlBase {
    [field: string]: unknown;

    constructor(args: Fields) {
        this.init(args);
    }

    init(_args: Fields): void {}
}

const emptyInit = TlBase.prototype.init;

const ownArgsBases = new Map<typeof TlBase, typeof TlBase>();

function withOwnArgs(base: typeof TlBase): typeof TlBase {
    let extended = ownArgsBases.get(base);
    if (!extended) {
        try {
            extended = new Function("Base", "return class extends Base { originalArgs = undefined; };")(base) as typeof TlBase;
        } catch {
            extended = base;
        }
        ownArgsBases.set(base, extended);
    }
    return extended;
}

function newRandomId(field: FieldDef, args: Fields): unknown {
    if (!field.isVector) return generateRandomLong(true);
    return ((args.id as unknown[]) || []).map(() => generateRandomLong(true));
}

function fieldsWithout(hidden: readonly unknown[], object: Fields, fields: readonly FieldDef[]): Fields {
    const shown: Fields = {};
    for (const { name } of fields) if (!hidden.includes(object[name])) shown[name] = object[name];
    return shown;
}

function describeInstances(prototype: object, classType: string, { fields, fullName, constructorId, subclassOfId }: ClassDef): void {
    Object.defineProperties(prototype, {
        CONSTRUCTOR_ID: { value: constructorId, writable: true, configurable: true },
        SUBCLASS_OF_ID: { value: subclassOfId, writable: true, configurable: true },
        className: { value: fullName, writable: true, configurable: true },
        classType: { value: classType, writable: true, configurable: true },
        originalArgs: {
            configurable: true,
            get(this: Fields) {
                return fieldsWithout([undefined], this, fields);
            },
            set(this: Fields, value: unknown) {
                Object.defineProperty(this, "originalArgs", { value, writable: true, enumerable: true, configurable: true });
            },
        },
        [INSPECT_CUSTOM]: {
            writable: true,
            enumerable: true,
            configurable: true,
            value(this: Fields, _depth: number, options: unknown, inspect?: (value: unknown, options: unknown) => string) {
                const shown = fieldsWithout([undefined, null], this, fields);
                return `${fullName} ${inspect ? inspect(shown, options) : JSON.stringify(shown)}`;
            },
        },
    });
}

export function defineClass(context: ClassContext, def: ClassDef, base?: TlBaseClass): TlClass {
    const { fields, fullName, constructorId, subclassOfId, isFunction, result } = def;
    const classType = isFunction ? "request" : "constructor";
    const resultItem = /Vector<(int|long|string)>/.exec(result)?.[1];
    const randomIdField = fields.find((field) => field.name === "randomId");
    const writeFields = fieldsWriter(def);

    const Base = (base ?? TlBase) as typeof TlBase;
    const { init, _completeRead: completeRead } = Base.prototype as TlBase & { _completeRead?: () => void };
    const readsWithoutInit = !!completeRead || init === emptyInit;
    const absentFields = base?.READ_FIELDS?.filter((name) => !fields.some((field) => field.name === name));

    let readObject: FieldsReader | undefined;
    let readArgs: FieldsReader | undefined;
    let copyFields: FieldsCopier | undefined;

    class TlConstructor extends withOwnArgs(Base) {
        static readonly CONSTRUCTOR_ID = constructorId;
        static readonly SUBCLASS_OF_ID = subclassOfId;
        static readonly className = fullName;
        static readonly classType = classType;
        static readonly hasParameters = fields.some((field) => !field.isFlagsIndicator);

        constructor(args?: Fields) {
            const given = args || {};
            super(given);
            this.originalArgs = given;
            (copyFields ??= compileFieldsCopier(fields))(this, given);
            if (randomIdField && !given.randomId) this.randomId = newRandomId(randomIdField, given);
        }

        static fromReader(this: TlClass, reader: Reader): TlObject {
            if (this === (TlConstructor as unknown) && readsWithoutInit && prototype.init === init) {
                const object = (readObject ??= compileFieldsReader(context, fields, prototype, absentFields))(reader) as TlObject;
                completeRead?.call(object);
                return object;
            }
            const object = Object.create(this.prototype) as TlObject;
            const args = (readArgs ??= compileFieldsReader(context, fields, Object.prototype))(reader);
            object.init(args);
            (copyFields ??= compileFieldsCopier(fields))(object, args);
            return object;
        }

        _coerceArgs(): void {
            for (const field of fields) {
                const value = this[field.name];
                const normalized = normalizeField(context, field, value);
                if (normalized !== value) this[field.name] = normalized;
            }
        }

        _write(writer: Writer, boxed = true): void {
            this._coerceArgs();
            if (boxed) writer.uint(constructorId);
            writeFields(writer, this);
        }

        getBytes(): Buffer {
            const writer = new Writer();
            this._write(writer);
            return writer.finish();
        }

        readResult(reader: Reader): unknown {
            if (!isFunction) throw new Error("`readResult()` called for non-request instance");
            if (resultItem) return readVector(context, reader, { type: resultItem, bare: true, useVectorId: true });
            if (result !== "X") return reader.tgReadObject();
            this._coerceArgs();
            const query = this.query as { readResult?: (reader: Reader) => unknown } | undefined;
            if (typeof query?.readResult !== "function") throw new TypeError("query must be a TL request");
            return query.readResult(reader);
        }

        resolve(client: TlClient, utils: TlUtils, seen = new Set<unknown>()): Promise<void> {
            if (!isFunction && !seen.size) return Promise.reject(new Error("`resolve()` called for non-request instance"));
            return resolveFields(context, fields, this, { client, utils, seen });
        }

        toJSON(): Fields {
            return { ...(this.originalArgs as Fields), className: fullName };
        }
    }

    const { prototype } = TlConstructor;
    describeInstances(prototype, classType, def);
    Object.defineProperty(TlConstructor, "name", { value: fullName, configurable: true });
    return TlConstructor as unknown as TlClass;
}
