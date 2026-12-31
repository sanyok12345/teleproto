const ESCAPED = /\\([\x01-\x7e])/g;

function isEscaped(text: string, index: number, begin: number): boolean {
    let first = index;
    while (first > begin && text[first - 1] === "\\") first--;
    return (index - first) % 2 === 1;
}

export function readUrl(source: string, begin: number): { url: string; end: number } | undefined {
    let end = source.indexOf(")", begin);
    while (end >= 0 && isEscaped(source, end, begin)) end = source.indexOf(")", end + 1);
    return end < 0 ? undefined : { url: source.slice(begin, end).replace(ESCAPED, "$1"), end: end + 1 };
}
