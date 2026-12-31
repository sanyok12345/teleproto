import type { KeyValueStorage } from "../KeyValueSession";

type Entry = [key: string, value: string];

const AT_ONCE = 100;

function isAboutPeer([key]: Entry): boolean {
    return key.includes(":");
}

function batchesOf(entries: Entry[]): Entry[][] {
    return Array.from({ length: Math.ceil(entries.length / AT_ONCE) }, (_, i) => entries.slice(i * AT_ONCE, (i + 1) * AT_ONCE));
}

export class BufferedStorage {
    private readonly changes = new Map<string, string>();

    constructor(private readonly storage: KeyValueStorage) {}

    get size(): number {
        return this.changes.size;
    }

    async get(key: string): Promise<string | undefined> {
        const value: unknown = this.changes.get(key) ?? (await this.storage.get(key)) ?? undefined;
        return value === undefined || typeof value === "string" ? value : JSON.stringify(value);
    }

    async getJson(key: string): Promise<any> {
        const text = await this.get(key);
        try {
            return JSON.parse(text || "null");
        } catch {
            return null;
        }
    }

    set(key: string, value: string): void {
        this.changes.set(key, value);
    }

    async writeAll(): Promise<void> {
        const entries = [...this.changes];
        await this.write(entries.filter(isAboutPeer), entries.filter((entry) => !isAboutPeer(entry)));
    }

    async write(...groups: Entry[][]): Promise<void> {
        const failures: unknown[] = [];
        for (const batch of groups.flatMap(batchesOf)) {
            await Promise.all(batch.map((entry) => this.writeOne(entry).catch((error) => failures.push(error))));
        }
        if (failures.length) throw failures[0];
    }

    forget(): void {
        this.changes.clear();
    }

    async clear(): Promise<void> {
        await this.storage.clear();
    }

    private async writeOne([key, value]: Entry): Promise<void> {
        if ((await this.storage.set(key, value)) === false) throw new Error(`The storage has not saved ${key}`);
        if (this.changes.get(key) === value) this.changes.delete(key);
    }
}
