import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sync as writeFile } from "write-file-atomic";
import type { StorageArea } from "./types";

function fileNames(key: string): string[] {
    const legacy = encodeURIComponent(key);
    const name = legacy.replace(/[!'()*]/g, (symbol) => `%${symbol.charCodeAt(0).toString(16).toUpperCase()}`);
    return name === legacy ? [name] : [name, legacy];
}

function keyOf(fileName: string): string[] {
    try {
        return [decodeURIComponent(fileName)];
    } catch {
        return [];
    }
}

function read(path: string): string | null {
    try {
        return readFileSync(path, "utf8");
    } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return null;
        throw error;
    }
}

export function open(directory: string): StorageArea {
    mkdirSync(directory, { recursive: true });
    const pathsOf = (key: string) => fileNames(key).map((name) => join(directory, name));
    return {
        keys: () => readdirSync(directory).flatMap(keyOf),
        get(key) {
            for (const path of pathsOf(key)) {
                const value = read(path);
                if (value !== null) return value;
            }
            return null;
        },
        set: (key, value, durable) => writeFile(pathsOf(key)[0], value, { encoding: "utf8", fsync: durable }),
        remove(key) {
            for (const path of pathsOf(key)) rmSync(path, { force: true });
        },
    };
}
