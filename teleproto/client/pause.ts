import { timers } from "../platform";
import type { TelegramBaseClient } from "./TelegramBaseClient";

const STEP_MS = 1000;

export async function pause(client: TelegramBaseClient, ms: number, signal?: AbortSignal): Promise<void> {
    for (let left = ms; left > 0 && !client._destroyed && !signal?.aborted; left -= STEP_MS) {
        await timers.sleep(Math.min(left, STEP_MS), { signal }).catch(() => {});
    }
}
