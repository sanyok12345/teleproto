import { NewMessage } from "teleproto/events";
import { startUser } from "../client.ts";

const client = await startUser();

client.updates.watch(["durov", "telegram"], async (event) => {
    const channel = await event.getChat();
    console.log(`${channel.title}: ${event.message.text}`);
}, { events: new NewMessage(), backfill: 100 });
