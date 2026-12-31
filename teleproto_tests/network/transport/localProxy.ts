import net, { type AddressInfo } from "node:net";
import { afterEach } from "vitest";
import type { ResolvedTransport } from "../../../teleproto/network/transport";

type Answer = Buffer | string | { last: Buffer | string };

const servers: net.Server[] = [];

afterEach(() => {
    for (const server of servers.splice(0)) server.close();
});

export const hex = (text: string) => Buffer.from(text.replace(/ /g, ""), "hex");
export const last = (words: Buffer | string = "") => ({ last: words });

export async function listen(onConnection: (socket: net.Socket) => void) {
    const server = net.createServer((socket) => {
        socket.on("error", () => {});
        onConnection(socket);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { host: "127.0.0.1", port: (server.address() as AddressInfo).port };
}

export async function localProxy(...answers: Answer[]) {
    const heard: Buffer[] = [];
    const address = await listen((socket) => {
        const left = [...answers];
        socket.on("data", (words) => {
            heard.push(words);
            const answer = left.shift();
            if (typeof answer === "object" && "last" in answer) socket.end(answer.last);
            else if (answer) socket.write(answer);
        });
    });
    return { address, heard };
}

export async function outcomeOf(route: ResolvedTransport, target = "149.154.167.51", port = 443) {
    const socket = new route.socket();
    const outcome = await socket.connect(port, target).then(() => "open", (error: Error & { proxyFailed?: boolean }) => error);
    await socket.close();
    return outcome;
}
