import { createInterface } from "node:readline/promises";
import type { Api } from "teleproto";
import { NewMessage } from "teleproto/events";
import { startUser } from "../client.ts";

const client = await startUser();
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const show = (message: Api.Message) => console.log(message.out ? "→" : "←", message.text || message.media?.className);

const dialogs = await client.getDialogs({ limit: 20 });
dialogs.forEach((dialog, index) => console.log(index, dialog.title));
const chat = dialogs[Number(await terminal.question("Which chat? "))].inputEntity;

const history = await client.getMessages(chat, { limit: 10 });
history.reverse().forEach(show);

client.updates.on(new NewMessage({ incoming: true, chats: [chat] }), (event) => show(event.message));
for await (const line of terminal) await client.sendMessage(chat, { message: line });

await client.disconnect();
