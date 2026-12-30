import type { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";

const PAUSE_MS = 30_000;

interface Lookup {
    task: Promise<Api.TypeInputPeer>;
    retryAt: number;
}

const lookups = new WeakMap<TelegramClient, Map<string, Lookup>>();

export function lookUpChat(client: TelegramClient, name: string): Promise<Api.TypeInputPeer> {
    let names = lookups.get(client);
    if (!names) lookups.set(client, (names = new Map()));
    const last = names.get(name);
    if (last && Date.now() < last.retryAt) return last.task;
    const lookup: Lookup = { task: client.getInputEntity(name), retryAt: Infinity };
    names.set(name, lookup);
    lookup.task.then(
        () => names.delete(name),
        (error) => {
            const waitMs = ((error as { seconds?: number })?.seconds ?? 0) * 1000;
            lookup.retryAt = client.connected ? Date.now() + Math.max(PAUSE_MS, waitMs) : 0;
        }
    );
    return lookup.task;
}
