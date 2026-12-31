import { Rich, RichContent } from "teleproto";
import { NewMessage } from "teleproto/events";
import { startBot } from "../client.ts";

const bot = await startBot();

const post = new RichContent()
    .heading(1, "Weekly report")
    .paragraph("Everything is ", Rich.bold("on time"), ".")
    .table([["Task", "Hours"], ["Release", "12"], ["Documentation", "7"]], { header: true })
    .list([{ text: "Tests", checked: true }, { text: "Changelog", checked: false }])
    .details("How the hours were counted", (more) => more.code("const hours = 12 + 7;", "typescript"));

bot.updates.on(new NewMessage({ pattern: /^\/report/ }), (event) =>
    event.message.reply({ richMessage: post })
);
