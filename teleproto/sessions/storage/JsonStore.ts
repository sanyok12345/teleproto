import { crc32 } from "../../Helpers";
import type { StorageArea } from "../../platform";

const MAX_REMEMBERED = 1000;

export class JsonStore {
    private readonly savedSums = new Map<string, number>();

    constructor(private readonly area: StorageArea) {}

    get(key: string): any {
        const text = this.area.get(key);
        if (text === null) return null;
        try {
            return JSON.parse(text);
        } catch {
            return text;
        }
    }

    set(key: string, value: unknown, isUrgent = true): boolean {
        const text = value === undefined || typeof value === "function" ? String(value) : JSON.stringify(value);
        if (this.savedSums.get(key) === this.sumOf(key, text)) return false;
        const isNew = this.area.get(key) !== text;
        if (isNew) this.area.set(key, text, isUrgent);
        if (!isUrgent) this.remember(key, this.sumOf(key, text));
        return isNew;
    }

    remove(key: string): void {
        this.area.remove(key);
    }

    keys(prefix: string): string[] {
        return this.area.keys().filter((key) => key.startsWith(prefix));
    }

    version(key: string): string | undefined {
        return this.area.version(key);
    }

    private sumOf(key: string, text: string): number {
        return crc32(`${this.area.version(key)} ${text}`) | 0;
    }

    private remember(key: string, sum: number): void {
        this.savedSums.set(key, sum);
        if (this.savedSums.size > MAX_REMEMBERED) this.savedSums.delete(this.savedSums.keys().next().value!);
    }
}
