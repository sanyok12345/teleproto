import { Api } from "../tl";

/** A JSON value for {@link TelegramClientParams.initParams}. */
export type InitParamValue = string | number | boolean | null | InitParamValue[] | { [key: string]: InitParamValue };

export function fromJsonValue(value: Api.TypeJSONValue): unknown {
    if (value instanceof Api.JsonObject) return Object.fromEntries(value.value.map((entry) => [entry.key, fromJsonValue(entry.value)]));
    if (value instanceof Api.JsonArray) return value.value.map(fromJsonValue);
    if (value instanceof Api.JsonNull) return null;
    return value.value;
}

export function jsonEntries(object: { [key: string]: InitParamValue | undefined }, path?: string): Api.JsonObjectValue[] {
    return Object.entries(object).flatMap(([key, value]) =>
        value === undefined ? [] : [new Api.JsonObjectValue({ key, value: toJsonValue(value, path ? `${path}.${key}` : key) })]
    );
}

function toJsonValue(value: InitParamValue, path: string): Api.TypeJSONValue {
    if (value === null) return new Api.JsonNull();
    if (typeof value === "string") return new Api.JsonString({ value });
    if (typeof value === "boolean") return new Api.JsonBool({ value });
    if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new TypeError(`initParams.${path} must be a finite number`);
        return new Api.JsonNumber({ value });
    }
    if (Array.isArray(value)) return new Api.JsonArray({ value: value.map((item, index) => toJsonValue(item, `${path}[${index}]`)) });
    if (typeof value === "object") return new Api.JsonObject({ value: jsonEntries(value, path) });
    throw new TypeError(`initParams.${path} is not a JSON value`);
}
