import { utils } from "teleproto";
import { startUser } from "../client.ts";

const client = await startUser();

client.updates.use(async (update, next) => {
    const startedAt = Date.now();
    await next();
    console.log(`Handled in ${Date.now() - startedAt} ms`);
});

client.updates.on("newChannelMessage", (update, next) => {
    console.log("A new post of Durov");
    return next();
}, { chats: ["durov"] });

client.updates.on(["newMessage", "newChannelMessage"], async (update) => {
    const chat = await update.context.getChat();
    const time = update.missed ? "while you were offline" : "now";
    console.log(`Message ${update.message.id} in ${utils.getDisplayName(chat!)}, ${time}`);
});

client.updates.on("userStatus", (update) => {
    console.log(`User ${update.userId}: ${update.status.className}`);
});

client.updates.catch(console.error);
