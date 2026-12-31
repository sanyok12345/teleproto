import { createServer, type IncomingMessage } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { json } from "node:stream/consumers";
import { KeyValueSession, type KeyValueStorage } from "teleproto/sessions";
import { newClient } from "../client.ts";

const db = new DatabaseSync("accounts.db");
db.exec("CREATE TABLE IF NOT EXISTS sessions (account TEXT, key TEXT, value TEXT, PRIMARY KEY (account, key))");

const storageOf = (account: string): KeyValueStorage => ({
    get: (key) => db.prepare("SELECT value FROM sessions WHERE account = ? AND key = ?").get(account, key)?.value as string,
    set: (key, value) => db.prepare("INSERT OR REPLACE INTO sessions VALUES (?, ?, ?)").run(account, key, value),
    clear: () => db.prepare("DELETE FROM sessions WHERE account = ?").run(account),
});

async function connect(token: string) {
    const [id] = token.split(":");
    const bot = newClient(new KeyValueSession(storageOf(id)));
    await bot.start({ botAuthToken: token });
    return [id, bot] as const;
}

const tokens = process.env.TG_BOT_TOKENS!.split(",");
const bots = new Map(await Promise.all(tokens.map(connect)));

async function send(request: IncomingMessage) {
    const { bot, chat, text } = (await json(request)) as Record<string, string>;
    const client = bots.get(bot);
    if (!client) throw new Error(`There is no bot ${bot}`);
    return client.sendMessage(chat, { message: text });
}

const server = createServer((request, response) => {
    if (request.headers["content-type"] !== "application/json") return response.writeHead(415).end();
    send(request)
        .then(({ id }) => response.end(JSON.stringify({ id })))
        .catch((error) => response.writeHead(400).end(error.message));
});

server.listen(8080, "127.0.0.1");
