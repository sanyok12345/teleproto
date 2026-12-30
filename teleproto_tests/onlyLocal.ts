import dgram from "node:dgram";
import dns from "node:dns";
import net from "node:net";
import { expect } from "vitest";

const LOCAL_HOST = /^(127\.|::1$|localhost$)/;

function refusal(target: string): Error {
    const { currentTestName = "a test" } = expect.getState();
    const error = new Error(`${currentTestName} may only connect to this machine, not to ${target}`);
    return Object.assign(error, { code: "ENETUNREACH" });
}

const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
    const [first] = Array.isArray(args[0]) ? args[0] : args;
    const { path, host = "127.0.0.1", port } = typeof first === "object" ? first : { path: undefined, host: args[1], port: first };
    if (path || typeof host !== "string" || LOCAL_HOST.test(host)) return connect.apply(this, args as never);
    process.nextTick(() => this.destroy(refusal(`${host}:${port}`)));
    return this;
} as never;

const { lookup } = dns;
Object.assign(dns, {
    lookup: (host: string, ...rest: any[]) =>
        LOCAL_HOST.test(host) ? (lookup as Function)(host, ...rest) : rest.at(-1)(refusal(host)),
});

dgram.Socket.prototype.send = () => {
    throw refusal("a UDP address");
};

globalThis.WebSocket = class {
    constructor(url: string) {
        throw refusal(url);
    }
} as never;

globalThis.fetch = async (url) => {
    throw refusal(String(url));
};
