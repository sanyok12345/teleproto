import type { StorageArea } from "./types";

export function open(_directory: string): StorageArea {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (!storage) throw new Error("localStorage is not available in this environment: use MemorySession or StringSession");
    return {
        keys: () => Array.from({ length: storage.length }, (_, index) => storage.key(index)!),
        version: (key) => storage.getItem(key) ?? undefined,
        get: (key) => storage.getItem(key),
        set: (key, value) => storage.setItem(key, value),
        remove: (key) => storage.removeItem(key),
    };
}
