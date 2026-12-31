import { createInterface } from "node:readline/promises";
import { TelegramClient, type PasskeyAuthenticator } from "teleproto";
import { StoreSession, type Session } from "teleproto/sessions";

const { TG_API_ID, TG_API_HASH, TG_BOT_TOKEN } = process.env;

export function newClient(session: Session, passkeyAuthenticator?: PasskeyAuthenticator) {
    return new TelegramClient(session, Number(TG_API_ID), TG_API_HASH!, { passkeyAuthenticator });
}

export async function ask(question: string) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question(question);
    terminal.close();
    return answer;
}

export async function startBot() {
    const bot = newClient(new StoreSession("sessions/bot"));
    await bot.start({ botAuthToken: TG_BOT_TOKEN! });
    return bot;
}

export async function startUser(passkeyAuthenticator?: PasskeyAuthenticator) {
    const client = newClient(new StoreSession("sessions/user"), passkeyAuthenticator);
    await client.start({
        phoneNumber: () => ask("Phone: "),
        phoneCode: () => ask("Code: "),
        password: () => ask("Cloud password: "),
        onError: console.error,
    });
    return client;
}
