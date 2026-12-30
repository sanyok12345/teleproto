export function castError(value: unknown, target: string): Error {
    const name = typeof value === "object" && value !== null && "className" in value ? value.className : value;
    return new Error(`Cannot cast ${name} to any kind of ${target}`);
}
