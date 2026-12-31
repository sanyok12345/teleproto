export interface StorageArea {
    keys(): string[];
    version(key: string): string | undefined;
    get(key: string): string | null;
    set(key: string, value: string, durable: boolean): void;
    remove(key: string): void;
}

export interface StorageOpener {
    open(directory: string): StorageArea;
}
