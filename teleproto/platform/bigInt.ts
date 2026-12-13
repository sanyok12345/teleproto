import bigInt = require("big-integer");

export function toNativeBigInt(value: bigInt.BigInteger | string | number | bigint): bigint {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") return BigInt(value);
    const wrapped = typeof value === "string" ? bigInt(value) : value;
    const raw = (wrapped as { value?: unknown }).value;
    return typeof raw === "bigint" ? raw : BigInt(wrapped.toString());
}
