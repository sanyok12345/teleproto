import type { Api } from "../tl";
import { pause } from "./pause";
import { Repeats, type Refusal } from "./rpc/Repeats";
import type { TelegramClient } from "./TelegramClient";

const PATIENCE_S = 24 * 3600;

export async function askPatiently<R extends Api.AnyRequest>(
    client: TelegramClient,
    request: R,
    signal: AbortSignal,
    onTrouble: () => void
): Promise<R["__response"]> {
    const repeats = new Repeats(1, PATIENCE_S);
    for (;;) {
        signal.throwIfAborted();
        try {
            return await client._ask(request, undefined, { maxRetryCount: 0 });
        } catch (error) {
            const seconds = repeats.pauseAfter(error as Refusal);
            if (seconds === undefined) throw error;
            onTrouble();
            await pause(client, seconds * 1000, signal);
        }
    }
}
