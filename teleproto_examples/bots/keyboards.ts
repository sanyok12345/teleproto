import { InlineKeyboard, ReplyKeyboard } from "teleproto";
import { CallbackQuery, InlineQuery, NewMessage } from "teleproto/events";
import { startBot } from "../client.ts";

const bot = await startBot();

const menu = new ReplyKeyboard([], { resize: true })
    .text("Counter")
    .requestPhone("Share my phone");

const counter = (count: number) =>
    new InlineKeyboard()
        .callback("−1", `count:${count - 1}`, { style: { color: "danger" } })
        .callback("+1", `count:${count + 1}`, { style: { color: "success" } })
        .row()
        .copy("Copy the number", String(count));

bot.updates.on(new NewMessage({ pattern: /^\/start/ }), (event) =>
    event.message.reply({ message: "What shall it be?", buttons: menu })
);

bot.updates.on(new NewMessage({ pattern: /^Counter$/ }), (event) =>
    event.message.reply({ message: "Count: 0", buttons: counter(0) })
);

bot.updates.on(new CallbackQuery({ pattern: /^count:(-?\d+)$/ }), (event) => {
    const count = Number(event.patternMatch[1]);
    return event.edit({ text: `Count: ${count}`, buttons: counter(count) });
});

bot.updates.on(new InlineQuery(), (event) =>
    event.answer([event.builder.article("Say it loud", { text: event.text.toUpperCase() || "HELLO" })])
);
