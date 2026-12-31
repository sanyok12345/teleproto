export function matchFrom(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
    pattern.lastIndex = index;
    return pattern.exec(text);
}

export function skip(pattern: RegExp, text: string, index: number): number {
    pattern.lastIndex = index;
    return pattern.test(text) ? pattern.lastIndex : index;
}
