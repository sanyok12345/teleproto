const CANONICAL = /^-?(0|[1-9][0-9]*)$/;

export function parseInteger(text: string, bits: 32 | 64): bigint | undefined {
    if (!CANONICAL.test(text) || text === "-0") return undefined;
    const value = BigInt(text);
    const limit = 1n << BigInt(bits - 1);
    return value >= -limit && value < limit ? value : undefined;
}

export function splitParameter(parameter: string): [string, string] {
    const equals = parameter.indexOf("=");
    return equals < 0 ? [parameter, ""] : [parameter.slice(0, equals), parameter.slice(equals + 1)];
}

export function toLowerAscii(text: string): string {
    return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

export function startsWithIgnoreCase(text: string, prefix: string): boolean {
    return toLowerAscii(text.slice(0, prefix.length)) === prefix;
}
