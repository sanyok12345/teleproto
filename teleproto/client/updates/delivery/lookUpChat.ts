import type { Api } from "../../../tl";
import type { TelegramClient } from "../../TelegramClient";
import { steadyNow } from "../steadyClock";

const PAUSE_MS = 30_000;
const ANSWER_WAIT_MS = 10_000;
const OWN_NAMES = ["me", "this", "self"];

interface Lookup {
    task: Promise<Api.TypeInputPeer>;
    retryAt: number;
}

const lookups = new WeakMap<TelegramClient, Map<string, Lookup>>();

async function savedPeer(client: TelegramClient, name: string): Promise<Api.TypeInputPeer> {
    return client.session.getInputEntity(name);
}

function pauseAfter({ code = 400, seconds = 0 }: { code?: number; seconds?: number }): number {
    const isAboutName = code >= 400 && code < 500 && code !== 401;
    return isAboutName ? Math.max(PAUSE_MS, seconds * 1000) : 0;
}

export async function lookUpChat(client: TelegramClient, name: string): Promise<Api.TypeInputPeer> {
    if (OWN_NAMES.includes(name)) return client.getInputEntity(name);
    let names = lookups.get(client);
    if (!names) lookups.set(client, (names = new Map()));
    const last = names.get(name);
    if (last && steadyNow() < last.retryAt) return savedPeer(client, name).catch(() => last.task);
    const lookup: Lookup = { task: client.getInputEntity(name), retryAt: steadyNow() + ANSWER_WAIT_MS };
    names.set(name, lookup);
    lookup.task.then(
        () => names.delete(name),
        (error) => (lookup.retryAt = client.connected ? steadyNow() + pauseAfter(error) : 0)
    );
    return lookup.task;
}
