import { errors } from "teleproto";
import { NewMessage } from "teleproto/events";
import { startBot } from "../client.ts";

const bot = await startBot();

bot.updates.on(new NewMessage({ pattern: /^\/start/ }), (event) =>
    event.message.reply({ message: "Try /time or /echo hello" })
);

bot.updates.on(new NewMessage({ pattern: /^\/time/ }), (event) =>
    event.message.reply({ message: new Date().toLocaleString() })
);

bot.updates.on(new NewMessage({ pattern: /^\/echo (.+)/ }), (event) =>
    event.message.reply({ message: event.patternMatch[1] })
);

bot.updates.catch(
    errors.handle({
        FloodWaitError: (error) => console.log(`Telegram asks to wait ${error.seconds} seconds`),
        RPCError: (error) => console.log(`Telegram has refused: ${error.errorMessage}`),
    })
);
