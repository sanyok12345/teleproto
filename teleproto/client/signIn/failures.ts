import type { UserPasswordAuthParams } from "../methods/auth";
import type { TelegramClient } from "../TelegramClient";
import { beforeRetry } from "../beforeRetry";

export const CANCELLED = "AUTH_USER_CANCEL";

export function errorMessageOf(error: unknown): string | undefined {
    return (error as { errorMessage?: string }).errorMessage;
}

export async function reportFailure(client: TelegramClient, authParams: UserPasswordAuthParams, error: unknown): Promise<void> {
    if ((error as Error | undefined)?.message === CANCELLED) throw error;
    if (await authParams.onError(error as Error)) throw new Error(CANCELLED);
    await beforeRetry(client, error);
}
