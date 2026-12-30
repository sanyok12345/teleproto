export interface StorageArea {
    keys(): string[];
    get(key: string): string | null;
    set(key: string, value: string, durable: boolean): void;
    remove(key: string): void;
}

export interface KeyValueStorage {
    open(directory: string): StorageArea;
}
