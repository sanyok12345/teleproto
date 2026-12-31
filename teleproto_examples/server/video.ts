import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { startBot } from "../client.ts";

const bot = await startBot();

async function stream(request: IncomingMessage, response: ServerResponse) {
    const [, chat, id] = request.url!.split("/");
    const [message] = await bot.getMessages(chat, { ids: Number(id) });
    const { size, mimeType } = message.video!;
    const start = Number(request.headers.range?.match(/\d+/)?.[0] ?? 0);

    response.writeHead(206, {
        "Content-Type": mimeType,
        "Content-Length": Number(size) - start,
        "Content-Range": `bytes ${start}-${Number(size) - 1}/${size}`,
    });
    await pipeline(bot.iterDownload(message, { offset: start }), response);
}

const server = createServer((request, response) => {
    stream(request, response).catch(() => response.destroy());
});

server.listen(8080, "127.0.0.1");
