import type { TlDefinition } from "../parser";
import { argNamesOf, isOptional, lowerFirst, typeName, upperFirst, valueType } from "./names";

type Arg = TlDefinition["argsConfig"][string];

const PRIMITIVE_TYPES = new Set(["int", "long", "int128", "int256", "double", "string", "Bool", "true", "bytes", "date", "#", "X", "Type", "Object"]);

const SHORTHANDS: Record<string, string> = {
    InputUser: " | UserInput | EntityLike",
    InputChannel: " | ChannelInput | EntityLike",
    InputPeer: " | EntityLike | bigint",
    InputDialogPeer: " | EntityLike | bigint",
    InputNotifyPeer: " | EntityLike | bigint",
    InputMessage: " | number",
};

export class InputTypes {
    private readonly constructorsOf = new Map<string, TlDefinition[]>();
    private readonly used = new Set<string>();
    private readonly definitions: TlDefinition[] = [];

    constructor(functions: TlDefinition[], constructors: TlDefinition[]) {
        for (const constructor of constructors) {
            const siblings = this.constructorsOf.get(constructor.result);
            if (siblings) siblings.push(constructor);
            else this.constructorsOf.set(constructor.result, [constructor]);
        }
        this.collect(functions);
    }

    renderArg(name: string, arg: Arg): string {
        const { type, isVector, skipConstructorId } = arg;
        const item = this.renderType(type, skipConstructorId);
        return `${name}${isOptional(name, arg) ? "?" : ""}: ${isVector ? `Array<${item}>` : item}`;
    }

    renderShapes(): string {
        const types = [...this.used];
        const shapes = this.definitions.map((definition) => this.renderShape(definition));
        return [...shapes, ...types.map((type) => this.renderUnion(type))].join("\n");
    }

    private collect(owners: TlDefinition[]): void {
        for (const owner of owners) {
            for (const { type } of Object.values(owner.argsConfig)) if (isTlType(type)) this.use(type);
        }
    }

    private use(type: string): void {
        const constructors = this.constructorsOf.get(type);
        if (!constructors || this.used.has(type)) return;
        this.used.add(type);
        for (const constructor of constructors) {
            this.definitions.push(constructor);
            this.collect([constructor]);
        }
    }

    private renderType(type: string | null, isBare: boolean): string {
        if (type === "X") return "RawRequest | AnyRequest";
        if (type && this.used.has(type)) return unionName(type);
        return valueType(type || "unknown", false, !isBare);
    }

    private renderShape(definition: TlDefinition): string {
        const { namespace, name, result, argsConfig } = definition;
        const isOnly = this.constructorsOf.get(result)!.length === 1;
        const tag = `${namespace ? `${namespace}.` : ""}${lowerFirst(name)}`;
        const fields = argNamesOf(definition).map((arg) => `    ${this.renderArg(arg, argsConfig[arg])};`);
        return [`  export interface ${shapeName(definition)} {`, `    _${isOnly ? "?" : ""}: "${tag}";`, ...fields, "  }"].join("\n");
    }

    private renderUnion(type: string): string {
        const shapes = this.constructorsOf.get(type)!.map(shapeName).join(" | ");
        return `  export type ${unionName(type)} = ${shapes} | ${typeName(type)}${SHORTHANDS[type] ?? ""};`;
    }
}

function isTlType(type: string | null): type is string {
    const name = type?.split(".").pop() ?? "";
    return /^[A-Z]/.test(name) && !PRIMITIVE_TYPES.has(type!) && !PRIMITIVE_TYPES.has(name);
}

function shapeName({ namespace, name }: TlDefinition): string {
    return `${namespace ? upperFirst(namespace) : ""}${upperFirst(name)}In`;
}

function unionName(type: string): string {
    return `Type${type.split(".").map(upperFirst).join("")}In`;
}
