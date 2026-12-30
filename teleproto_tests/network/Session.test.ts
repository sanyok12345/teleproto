import { afterEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { Logger } from "../../teleproto/extensions";
import { MTProtoSender } from "../../teleproto/network";
import type { Connection } from "../../teleproto/network/connection";
import { type SessionOptions } from "../../teleproto/network/session/Session";
import { InvalidBufferError } from "../../teleproto/errors";
import { FakeServer, knownKey } from "./fakeServer";

afterEach(() => void vi.useRealTimers());

async function microtasks(count: number) {
    for (let i = 0; i < count; i++) await undefined;
}

class SilentConnection {
    socket = {};
    usesRandomPadding = false;
    private fail?: (error: Error) => void;

    async connect() {}

    async send() {
        await microtasks(5);
    }

    recv() {
        return new Promise<Buffer>((_, reject) => (this.fail = reject));
    }

    async disconnect() {
        this.fail?.(new Error("closed"));
    }

    clone() {
        return new SilentConnection();
    }
}

const connection = () => new SilentConnection() as unknown as Connection;
const logger = new Logger("none" as never);

async function session(options: Partial<SessionOptions> = {}) {
    const key = new AuthKey();
    await key.setKey(Buffer.alloc(256, 1));
    const client = { _buildInitConnection: (query: Api.AnyRequest) => query } as unknown as SessionOptions["client"];
    return new MTProtoSender(key, { logger, dcId: 2, client, isMainSender: false, ...options });
}

async function online(server: FakeServer, options: Partial<SessionOptions> = {}, client: object = {}) {
    vi.useFakeTimers();
    const sender = new MTProtoSender(knownKey(), {
        logger,
        dcId: 2,
        client: { _buildInitConnection: (query: Api.AnyRequest) => query, updateManager: { catchUp() {} }, ...client } as never,
        isMainSender: false,
        ...options,
    });
    const connecting = sender.connect(server.connection());
    connecting.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    return { sender, connecting };
}

const dc = () => new Api.NearestDc({ country: "NL", thisDc: 2, nearestDc: 2 });
const question = () => new Api.help.GetNearestDc();

const unknownKey = new InvalidBufferError(Buffer.from("6cfeffff", "hex"));

const refuse = () => {
    throw new Error("ECONNREFUSED");
};

test("a message sent during an outage waits only for those sent with it", async () => {
    const server = new FakeServer();
    const { sender } = await online(server);
    const message = (text: string) => new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: text, randomId: bigInt(1) });
    sender.send(message("1")).catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    server.accept = refuse;
    server.drop();
    await vi.advanceTimersByTimeAsync(0);
    for (const text of ["2", "3"]) sender.send(message(text)).catch(() => {});
    server.accept = () => {};
    await vi.advanceTimersByTimeAsync(3000);
    const sent = server.requests.filter(({ name }) => name === "messages.SendMessage");
    const [first, second, third] = ["1", "2", "3"].map((text) => sent.find(({ request }) => request.message === text)!);
    expect([first.after, second.after, third.after]).toEqual([undefined, undefined, `${second.msgId}`]);
    await sender.disconnect();
});
