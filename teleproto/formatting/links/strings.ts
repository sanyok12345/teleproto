const CANONICAL = /^-?(0|[1-9][0-9]*)$/;

export function parseInteger(text: string, bits: 32 | 64): bigint | undefined {
    if (!CANONICAL.test(text) || text === "-0") return undefined;
    const value = BigInt(text);
    const limit = 1n << BigInt(bits - 1);
    return value >= -limit && value < limit ? value : undefined;
}

export function toInt32(text: string): number {
    let i = 0;
    let negative = false;
    if (text[0] === "-") {
        negative = true;
        i++;
    }
    let value = 0;
    for (; i < text.length && text[i] >= "0" && text[i] <= "9"; i++) {
        value = (Math.imul(value, 10) + text.charCodeAt(i) - 48) >>> 0;
    }
    if (value > 0x7fffffff) {
        value = (~value + 1) >>> 0;
        negative = !negative;
        if (value > 0x7fffffff) return -0x80000000;
    }
    return negative && value ? -value : value;
}

export function splitParameter(parameter: string): [string, string] {
    const equals = parameter.indexOf("=");
    return equals < 0 ? [parameter, ""] : [parameter.slice(0, equals), parameter.slice(equals + 1)];
}

export function toLowerAscii(text: string): string {
    return /[A-Z]/.test(text) ? text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()) : text;
}

export function startsWithIgnoreCase(text: string, prefix: string): boolean {
    return toLowerAscii(text.slice(0, prefix.length)) === prefix;
}
