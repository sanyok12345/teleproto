import { once } from "node:events";
import nodeNet, { type LookupFunction, type Socket } from "node:net";
import nodeTls from "node:tls";
import type { ConnectOptions, HostAddress } from "./types";

const NEXT_ADDRESS_MS = 1_000;

function inTurn(addresses: HostAddress[]) {
    const [{ address, family }] = addresses;
    const lookup: LookupFunction = (_host, { all }, done) => (all ? done(null, addresses) : done(null, address, family));
    return { lookup, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: NEXT_ADDRESS_MS };
}

function dial({ host, port, addresses, tls }: ConnectOptions): Socket {
    const target = { host, port, ...(addresses && inTurn(addresses)) };
    if (!tls) return nodeNet.connect(target);
    return nodeTls.connect({ ...target, servername: nodeNet.isIP(host) ? undefined : host });
}

export async function openSocket<T>(options: ConnectOptions, talk: (socket: Socket) => Promise<T>): Promise<T> {
    const { host, port, tls, timeoutMs, timeoutError, signal } = options;
    signal?.throwIfAborted();
    const socket = dial(options);
    const broken = new Promise<never>((_, reject) => {
        socket.once("error", reject);
        socket.once("close", () => reject(new Error(`${host}:${port} closed the connection`)));
    });
    const cancel = () => socket.destroy(signal?.reason);
    signal?.addEventListener("abort", cancel);
    const timer = timeoutMs && setTimeout(() => socket.destroy(timeoutError?.()), timeoutMs);
    try {
        await Promise.race([once(socket, tls ? "secureConnect" : "connect"), broken]);
        options.onConnected?.(socket.remoteAddress);
        return await Promise.race([talk(socket), broken]);
    } catch (error) {
        socket.destroy();
        throw error instanceof AggregateError ? error.errors.at(-1) : error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
    }
}
