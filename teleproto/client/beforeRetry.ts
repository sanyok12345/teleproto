import { timers } from "../platform";
import type { TelegramClient } from "./TelegramClient";

const FAST_FAILURE_MS = 100;
const MAX_FAST_FAILURES = 10;
const PAUSE_MS = 1000;

const failures = new WeakMap<TelegramClient, { count: number; at: number }>();

export async function beforeRetry(client: TelegramClient, error: unknown): Promise<void> {
    if (client._destroyed) throw error;
    const last = failures.get(client);
    const count = last && Date.now() - last.at < FAST_FAILURE_MS ? last.count + 1 : 1;
    if (count >= MAX_FAST_FAILURES) {
        if (!client._sender || client._sender.userDisconnected) throw error;
        await timers.sleep(PAUSE_MS);
    }
    failures.set(client, { count, at: Date.now() });
}
