import { vi } from "vitest";
import bigInt from "big-integer";
import { Api, type TelegramClient } from "../../../teleproto";
import type { TelegramClientParams } from "../../../teleproto/client/TelegramBaseClient";
import { KeyExchange } from "../../../teleproto/network/mtproto/keyExchange/KeyExchange";
import type { MemorySession } from "../../../teleproto/sessions";
import { FakeServer, clientOf, config, knownKey } from "../fakeServer";

type Answer = ReturnType<FakeServer["answer"]>;

const PLACES: Record<string, { name: string; dcId: number; mediaOnly?: boolean; cdn?: boolean }> = {
    "10.0.0.2": { name: "dc2", dcId: 2 },
    "10.0.1.2": { name: "dc2 media", dcId: 2, mediaOnly: true },
    "10.0.0.4": { name: "dc4", dcId: 4 },
    "10.0.1.4": { name: "dc4 media", dcId: 4, mediaOnly: true },
    "10.0.2.3": { name: "dc203", dcId: 203, cdn: true },
};

export const ONLINE_FOR_MS = 300_000;

export function settings(): Api.Config {
    const dcOptions = Object.entries(PLACES).map(([ip, { dcId: id, mediaOnly, cdn }]) => ({ id, ip, mediaOnly, cdn }));
    return Object.assign(config(dcOptions), { onlineCloudTimeoutMs: ONLINE_FOR_MS });
}

export const refusal = (errorCode: number, errorMessage: string) => new Api.RpcError({ errorCode, errorMessage });
export const nearest = (thisDc: number) => new Api.NearestDc({ country: "NL", thisDc, nearestDc: thisDc });
export const ownUser = (fields: { bot?: boolean; premium?: boolean } = {}) => new Api.User({ id: bigInt(1), accessHash: bigInt(1), self: true, ...fields });
export const signedIn = (user = ownUser()) => new Api.auth.Authorization({ user });
export const updateState = () => new Api.updates.State({ pts: 1, qts: 1, date: 1, seq: 1, unreadCount: 0 });
export const question = () => new Api.help.GetNearestDc();

const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(0), thumbSize: "" });
export const filePart = () => new Api.upload.GetFile({ location, offset: bigInt(0), limit: 4096 });
export const fileBytes = () => new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(4) });

function usualAnswer(request: unknown, dcId: number): Answer {
    if (request instanceof Api.help.GetConfig) return settings();
    if (request instanceof Api.help.GetNearestDc) return nearest(dcId);
    if (request instanceof Api.help.GetCdnConfig) return new Api.CdnConfig({ publicKeys: [] });
    if (request instanceof Api.updates.GetState) return updateState();
    if (request instanceof Api.updates.GetDifference) return new Api.updates.DifferenceEmpty({ date: 1, seq: 1 });
    if (request instanceof Api.auth.ExportAuthorization) return new Api.auth.ExportedAuthorization({ id: bigInt(1), bytes: Buffer.alloc(4) });
    if (request instanceof Api.auth.ImportAuthorization) return signedIn();
    return request instanceof Api.upload.GetFile ? fileBytes() : undefined;
}

export class Telegram {
    readonly dialed: string[] = [];
    readonly asked: string[] = [];
    accept: (place: string) => void | Promise<void> = () => {};
    private readonly servers = new Map<string, FakeServer>();

    constructor(private readonly answer: (request: any, place: string) => Answer = () => undefined) {}

    at(place: string): FakeServer {
        let server = this.servers.get(place);
        if (!server) this.servers.set(place, (server = this.serverOf(place)));
        return server;
    }

    askedSince(kinds: RegExp): string[] {
        return this.asked.splice(0).filter((question) => kinds.test(question));
    }

    client(options: TelegramClientParams = {}, session?: MemorySession): TelegramClient {
        const client = clientOf(this.at("dc2"), options, session);
        client._log.setLevel("none" as never);
        client.session.setDC(2, "10.0.0.2", 443);
        vi.mocked(client._createConnection).mockImplementation(({ ipAddress, port }) => this.at(PLACES[ipAddress]?.name ?? ipAddress).connection(ipAddress, port));
        return client;
    }

    async connected(options?: TelegramClientParams, session?: MemorySession): Promise<TelegramClient> {
        const client = this.client(options, session);
        const connecting = client.connect();
        await vi.advanceTimersByTimeAsync(100);
        await connecting;
        this.asked.length = 0;
        return client;
    }

    private serverOf(place: string): FakeServer {
        const server = new FakeServer();
        const { dcId = 0 } = Object.values(PLACES).find(({ name }) => name === place) ?? {};
        server.accept = () => {
            this.dialed.push(place);
            return this.accept(place);
        };
        server.answer = (request) => {
            const { className } = request;
            if (className.includes(".") || className === "DestroyAuthKey") this.asked.push(`${className} at ${place}`);
            if (className === "DestroyAuthKey") server.push(new Api.DestroyAuthKeyOk().getBytes());
            return this.answer(request, place) ?? usualAnswer(request, dcId);
        };
        return server;
    }
}

export function countNewKeys() {
    return vi.spyOn(KeyExchange.prototype, "run").mockImplementation(async () => {
        const expiresAt = Date.now() / 1000 + 80_000;
        return { authKey: knownKey(), timeOffset: 0, serverSalt: bigInt(7), expiresAt };
    });
}

export async function after<T>(ms: number, promise: Promise<T>): Promise<T> {
    promise.catch(() => {});
    await vi.advanceTimersByTimeAsync(ms);
    return promise;
}
