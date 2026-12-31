import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const SOURCE = fileURLToPath(new URL("../../teleproto/", import.meta.url));
/** How high the folders of the network are. A folder knows only those that are not above it. */
const HEIGHTS: Record<string, number> = { transport: 0, connection: 0, mtproto: 1, session: 2, dc: 3 };
const ABOVE = ["client", "compat", "events", "sessions"];
const PARTS_OF_A_SESSION = ["requests", "keys", "link", "connecting"];
/** What a part of the session is given by one above it, and so names as a type. */
const GIVEN = new Set(["keys/KeyMaker.ts -> connecting/Dialer", "keys/KeyOpening.ts -> link/SessionLink", "link/SessionLink.ts -> connecting/Route"]);

interface Import {
    readonly from: string[];
    readonly to: string[];
    readonly isType: boolean;
}

function filesIn(folder: string): string[] {
    return readdirSync(folder).flatMap((name) => {
        const path = join(folder, name);
        return statSync(path).isDirectory() ? filesIn(path) : path.endsWith(".ts") ? [path] : [];
    });
}

const files = Object.keys(HEIGHTS)
    .flatMap((folder) => filesIn(join(SOURCE, "network", folder)))
    .filter((file) => !file.endsWith("index.ts"));

function importsOf(file: string): Import[] {
    const statements = readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(type\s)?[^;]*?from\s+"(\.[^"]+)"/gm);
    return [...statements].map(([, isType, target]) => {
        const path = resolve(dirname(file), target);
        const placeOf = (place: string) => relative(SOURCE, place).split(sep);
        return { from: placeOf(file), to: placeOf(existsSync(`${path}.ts`) ? path : join(path, "index")), isType: !!isType };
    });
}

const imports = files.flatMap(importsOf);

test("no folder of the network knows one above it, not even its types", () => {
    expect(imports.length).toBeGreaterThan(300);
    const upward = imports.filter(({ from, to }) => ABOVE.includes(to[0]) || (to[0] === "network" && HEIGHTS[to[1]] > HEIGHTS[from[1]]));
    expect(upward.map(({ from, to }) => `${from.join("/")} -> ${to.join("/")}`)).toEqual([]);
});

test("the parts of a session know each other in one direction", () => {
    const placeOf = (path: string[]) => (path[0] === "network" && path[1] === "session" && path.length === 4 ? PARTS_OF_A_SESSION.indexOf(path[2]) : -1);
    const upward = imports.filter(({ from, to }) => placeOf(from) >= 0 && placeOf(to) > placeOf(from));
    const named = upward.map(({ from, to, isType }) => `${from.slice(2).join("/")} -> ${to.slice(2).join("/")}${isType ? "" : " (a value)"}`);
    expect(named.filter((name) => !GIVEN.has(name))).toEqual([]);
});

test("no file of the network needs itself in a circle", () => {
    const needs = new Map<string, string[]>();
    for (const { from, to, isType } of imports) if (!isType) needs.set(from.join("/"), [...(needs.get(from.join("/")) ?? []), `${to.join("/")}.ts`]);
    const circles: string[] = [];
    const done = new Set<string>();
    const visit = (file: string, trail: string[]) => {
        if (trail.includes(file)) return void circles.push([...trail.slice(trail.indexOf(file)), file].join(" -> "));
        if (done.has(file)) return;
        for (const other of needs.get(file) ?? []) visit(other, [...trail, file]);
        done.add(file);
    };
    for (const file of needs.keys()) visit(file, []);
    expect(circles).toEqual([]);
});
