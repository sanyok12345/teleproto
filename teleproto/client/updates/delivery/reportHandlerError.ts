import type { TelegramClient } from "../../TelegramClient";

export async function reportHandlerError(client: TelegramClient, error: unknown): Promise<void> {
    if (client._errorHandler) {
        try {
            await client._errorHandler(error as Error);
        } catch (failure) {
            client._log.error(`Error in update error handler: ${failure}`);
        }
    }
    client._log.error(`Error in event handler: ${error}`);
}
