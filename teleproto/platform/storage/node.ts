import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./replaceFile";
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

function versionOf(path: string): string[] {
    const file = statSync(path, { throwIfNoEntry: false });
    return file ? [`${file.ino}:${file.size}:${file.mtimeMs}`] : [];
}

export function open(directory: string): StorageArea {
    mkdirSync(directory, { recursive: true });
    const pathsOf = (key: string) => fileNames(key).map((name) => join(directory, name));
    return {
        keys: () => readdirSync(directory).flatMap(keyOf),
        version: (key) => pathsOf(key).flatMap(versionOf)[0],
        get(key) {
            for (const path of pathsOf(key)) {
                const value = read(path);
                if (value !== null) return value;
            }
            return null;
        },
        set: (key, value, durable) => replaceFile(pathsOf(key)[0], value, durable),
        remove(key) {
            for (const path of pathsOf(key)) rmSync(path, { force: true });
        },
    };
}
