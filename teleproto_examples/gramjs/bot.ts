import { Api, TelegramClient } from "teleproto"; // was "telegram"
import { NewMessage, type NewMessageEvent } from "teleproto/events";
import { CallbackQuery, type CallbackQueryEvent } from "teleproto/events/CallbackQuery";
import { StringSession } from "teleproto/sessions";
import { Button } from "teleproto/tl/custom/button";

const { TG_API_ID, TG_API_HASH, TG_BOT_TOKEN, TG_STRING_SESSION } = process.env;

const client = new TelegramClient(new StringSession(TG_STRING_SESSION), Number(TG_API_ID), TG_API_HASH!, {
    connectionRetries: 5,
});
await client.start({ botAuthToken: TG_BOT_TOKEN! });

client.addEventHandler(async (event: NewMessageEvent) => {
    await client.sendMessage(event.message.chatId!, {
        message: "**Hello!** What do you want to know?",
        buttons: [[Button.inline("My ID", Buffer.from("id")), Button.inline("Data center", Buffer.from("dc"))]],
    });
}, new NewMessage({ pattern: /^\/start/ }));

client.addEventHandler(async (event: CallbackQueryEvent) => {
    const config = await client.invoke(new Api.help.GetConfig());
    const answers: Record<string, string> = { id: `${event.senderId}`, dc: `${config.thisDc}` };
    await event.answer({ message: answers[event.data!.toString()], alert: true });
}, new CallbackQuery({}));
