import type bigInt from "big-integer";
import { crc32 } from "../../Helpers";
import type { BufferedStorage } from "./BufferedStorage";
import { markedIdsOf, PHONE, USERNAME } from "./peerRow";

const MAX_WAITING = 30_000;
const MAX_REMEMBERED = 10_000;

export class PeerTable {
    private readonly savedSums = new Map<number, number>();

    constructor(private readonly storage: BufferedStorage) {}

    add(row: any[]): void {
        const id = String(row[0]);
        const text = JSON.stringify(row);
        const sum = crc32(text) | 0;
        if (this.savedSums.get(Number(id)) === sum || this.storage.size >= MAX_WAITING) return;
        this.remember(Number(id), sum);
        this.storage.set(`peer:${id}`, text);
        if (row[USERNAME]) this.storage.set(`username:${row[USERNAME]}`, id);
        if (row[PHONE]) this.storage.set(`phone:${row[PHONE]}`, id);
    }

    async findById(id: string | bigInt.BigInteger, isExact: boolean): Promise<any[] | undefined> {
        for (const markedId of markedIdsOf(id, isExact)) {
            const row = await this.storage.getJson(`peer:${markedId}`);
            if (row) return row;
        }
        return undefined;
    }

    async findBy(name: "username" | "phone", value: string): Promise<any[] | undefined> {
        const id = await this.storage.get(`${name}:${value}`);
        const row = id ? await this.storage.getJson(`peer:${id}`) : undefined;
        return row?.[name === "phone" ? PHONE : USERNAME] === value ? row : undefined;
    }

    forget(): void {
        this.savedSums.clear();
    }

    private remember(id: number, sum: number): void {
        this.savedSums.set(id, sum);
        if (this.savedSums.size > MAX_REMEMBERED) this.savedSums.delete(this.savedSums.keys().next().value!);
    }
}
