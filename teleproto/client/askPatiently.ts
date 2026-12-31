import { SessionReplacedError } from "../network/session/SessionStopped";
import type { Api } from "../tl";
import { TransferRetries, type TransferError } from "./files/TransferRetries";
import { pause } from "./pause";
import type { TelegramClient } from "./TelegramClient";

const PATIENCE_S = 24 * 3600;

export async function askPatiently<R extends Api.AnyRequest>(
    client: TelegramClient,
    request: R,
    signal: AbortSignal,
    onTrouble: () => void
): Promise<R["__response"]> {
    const retries = new TransferRetries(PATIENCE_S);
    for (;;) {
        signal.throwIfAborted();
        try {
            return await client.invoke(request, undefined, { maxRetryCount: 0 });
        } catch (error) {
            if (error instanceof SessionReplacedError) continue;
            const seconds = retries.pauseAfter(error as TransferError);
            if (seconds === undefined) throw error;
            onTrouble();
            await pause(client, seconds * 1000, signal);
        }
    }
}
