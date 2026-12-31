import type { Socket } from "node:net";
import { Buffer } from "../buffer";
import { openSocket } from "./openSocket";
import { ProxyPeer } from "./ProxyPeer";
import type { HttpConnectOptions, HttpConnectResponse } from "./types";

const ANSWER = /^HTTP\/1\.[01] (\d{3})$/;
const ANSWER_LENGTH = 12;

export function httpConnect(options: HttpConnectOptions): Promise<HttpConnectResponse<Socket>> {
    const { host, port, target, headers } = options;
    return openSocket(options, async (socket) => {
        const proxy = new ProxyPeer(socket);
        const fields = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
        proxy.write(`CONNECT ${target} HTTP/1.1\r\n${fields.join("")}\r\n`);
        const [, status] = ANSWER.exec((await proxy.read(ANSWER_LENGTH)).toString("latin1")) ?? [];
        if (!status) throw new Error(`${host}:${port} does not speak HTTP`);
        const statusMessage = (await proxy.readLine()).trim();
        if (status.startsWith("2")) {
            while (await proxy.readLine());
            proxy.assertNothingUnread();
        }
        return { statusCode: Number(status), statusMessage, socket, head: Buffer.alloc(0) };
    });
}
