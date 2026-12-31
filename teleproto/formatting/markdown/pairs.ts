import type { Marker, MarkerChar } from "./markers";

export type Pair = readonly [open: Marker, close: Marker];

const CHARS: readonly MarkerChar[] = ["_", "*", "~", "|"];

function pairMarkers(markers: readonly Marker[]): { pairs: Pair[]; unpaired: boolean } {
    const pairs: Pair[] = [];
    const open = new Map<MarkerChar, Marker>();
    for (const marker of markers) {
        const start = open.get(marker.char);
        if (!start) {
            if (marker.opens) open.set(marker.char, marker);
        } else if (marker.closes) {
            if (marker.at > start.at + 2) pairs.push([start, marker]);
            open.delete(marker.char);
        }
    }
    return { pairs, unpaired: open.size > 0 };
}

function isSpaceBefore(text: string, { at, part }: Marker): boolean {
    return at > part.begin ? /\s/.test(text[at - 1]) : at === 0;
}

function isSpaceAfter(text: string, { at, part }: Marker): boolean {
    return at + 2 < part.end ? /\s/.test(text[at + 2]) : part.end === text.length;
}

function isLoose(text: string, [open, close]: Pair): boolean {
    return open.part !== close.part && (isSpaceAfter(text, open) || isSpaceBefore(text, close));
}

function pairStyleAcrossCode(text: string, parts: readonly Marker[][]): Pair[] {
    const flanked = parts.map((markers) => markers.filter((marker) => !isSpaceBefore(text, marker) || !isSpaceAfter(text, marker)));
    const unpaired = [...parts.keys()].filter((part) => pairMarkers(flanked[part]).unpaired);
    const joined: Pair[][] = [];
    const covered = new Set<number>();
    for (let i = 1; i < unpaired.length; i++) {
        const [first, last] = [unpaired[i - 1], unpaired[i]];
        const region = pairMarkers(flanked.slice(first, last + 1).flat());
        if (region.unpaired || region.pairs.some((pair) => isLoose(text, pair))) continue;
        joined.push(region.pairs);
        for (let part = first; part <= last; part++) covered.add(part);
        i++;
    }
    if (!covered.size) return pairInParts(parts);
    return [...joined.flat(), ...pairInParts(parts.filter((_, part) => !covered.has(part)))];
}

export function pairInParts(parts: readonly Marker[][]): Pair[] {
    return parts.flatMap((markers) => pairMarkers(markers).pairs);
}

export function pairAcrossCode(text: string, parts: readonly Marker[][]): Pair[] {
    if (parts.length < 2) return pairInParts(parts);
    return CHARS.flatMap((char) => pairStyleAcrossCode(text, parts.map((markers) => markers.filter((marker) => marker.char === char))));
}
