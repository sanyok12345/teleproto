import { afterEach, beforeEach, expect, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { Logger } from "../../teleproto/extensions";
import { MTProtoSession, UpdateConnectionState, type Connection } from "../../teleproto/network";
import type { Route } from "../../teleproto/network/session/connecting/Route";
import type { DataCenter } from "../../teleproto/network/session/DataCenter";
import type { SessionOptions } from "../../teleproto/network/session/SessionOptions";
import { FakeServer, knownKey } from "./fakeServer";
import { KeyServer } from "./keyServer";

/** What the clock of the system says when a test begins, in seconds. */
export const NOW = 1_700_000_000;

export const logger = new Logger("none" as never);

export const question = () => new Api.help.GetNearestDc();
export const nearest = (thisDc = 2) => new Api.NearestDc({ country: "NL", thisDc, nearestDc: 2 });
export const answersQuestions = (request: unknown) => (request instanceof Api.help.GetNearestDc ? nearest() : undefined);
export const message = (text: string) => new Api.messages.SendMessage({ peer: new Api.InputPeerSelf(), message: text, randomId: bigInt(1) });
export const refusal = (errorCode: number, errorMessage: string) => new Api.RpcError({ errorCode, errorMessage });

export const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
export const refuse = () => {
    throw new Error("ECONNREFUSED");
};

/** Salts for the next three hours, so that a session does not have to ask for them. */
export const knownSalts = () => [0, 1, 2].map((hour) => ({ salt: BigInt(hour), validSince: NOW + hour * 3600 - 60, validUntil: NOW + (hour + 2) * 3600 }));

const introduction = { apiId: 1, deviceModel: "device", systemVersion: "system", appVersion: "app", systemLangCode: "en", langPack: "", langCode: "" };
export const client = { _buildInitConnection: (query: Api.AnyRequest) => new Api.InitConnection({ ...introduction, query }) };

export interface Setting extends Partial<DataCenter> {
    server?: FakeServer;
    /** Whether the server can make keys. */
    makesKeys?: boolean;
}

/** A server whose connections do not tell the one who reads that they were closed. */
export function serverWithDeafConnections(): FakeServer {
    const server = new FakeServer();
    const connection = server.connection.bind(server);
    server.connection = (...address) => {
        const made = connection(...address);
        const recv = made.recv.bind(made);
        const deaf = (error: Error) => (error.message === "closed" ? new Promise<never>(() => {}) : Promise.reject(error));
        return Object.assign(made, { recv: () => recv().catch(deaf) });
    };
    return server;
}

/** A server whose connections have only the members that version 1.237 asked for, as those of some programs. */
export function serverWithPlainConnections(): FakeServer {
    const server = new FakeServer();
    const connection = server.connection.bind(server);
    server.connection = (...address) => {
        const { connect, disconnect, send, recv, socket, usesRandomPadding } = connection(...address);
        return { connect, disconnect, send, recv, socket, usesRandomPadding, clone: () => server.connection(...address), toString: () => "plain" } as unknown as Connection;
    };
    return server;
}

/** A route to a server, and what sessions say about its address. */
export function routeTo(server: FakeServer) {
    const told: string[] = [];
    const tell = (what: string) => () => void told.push(what);
    const health = { worked: tell("good"), failed: tell("bad"), checking: tell("checked"), checked() {} };
    const route: Route = { isProxied: false, next: () => ({ connection: server.connection(), health, needsCheck: false, isDirect: true }) };
    return { route, heard: () => [...new Set(told.splice(0))] };
}

const sessions = new Set<MTProtoSession>();
const servers = new Set<FakeServer>();
const unhandled: unknown[] = [];
const note = (error: unknown) => void unhandled.push(error);

/** A session at a fake server that answers questions, and all it has told the program. */
export async function openSession(options: Partial<SessionOptions> = {}, { server = new FakeServer(), makesKeys = false, ...center }: Setting = {}) {
    if (makesKeys) server.keyServer ??= await KeyServer.create();
    if (!servers.has(server)) server.answer = answersQuestions;
    const told: string[] = [];
    const dc: DataCenter = { dcId: options.dcId ?? 2, authKey: knownKey(), authorized: true, salts: [], findServerKey: server.keyServer?.findKey, ...center };
    const session = new MTProtoSession(dc, {
        logger,
        dcId: dc.dcId,
        isMainSender: true,
        lifecycleCallback: (event) => void told.push(event),
        updateCallback: (_client, update) => void told.push(update instanceof UpdateConnectionState ? `state ${update.state}` : update.className),
        ...options,
        client: { ...client, ...options.client } as SessionOptions["client"],
    });
    sessions.add(session);
    servers.add(server);
    const connecting = session.connect(server.connection());
    connecting.catch(() => {});
    return { server, session, dc, told, connecting };
}

/** Lets everything happen that is waiting only for other tasks to end. */
export async function settle() {
    for (let i = 0; i < 30; i++) await undefined;
}

/** What became of a promise until now, in one word or two. */
export async function outcome(promise: Promise<unknown>): Promise<string> {
    const ended = promise.then(
        (value) => (value as { className?: string } | undefined)?.className ?? String(value),
        (error) => `${error.name === "Error" ? error.constructor.name : error.name}: ${error.errorMessage ?? error.message}`
    );
    return Promise.race([ended, settle().then(() => "waits")]);
}

/** Stops the clock for the tests of a file. After each of them its sessions are stopped and must have left nothing behind. */
export function stopTheClock() {
    beforeEach(() => {
        vi.useFakeTimers({ now: NOW * 1000 });
        unhandled.length = 0;
        process.on("unhandledRejection", note).on("uncaughtException", note);
    });
    afterEach(async () => {
        for (const server of servers) server.stop();
        for (const session of sessions) void session.disconnect();
        await settle();
        const left = { timers: vi.isFakeTimers() ? vi.getTimerCount() : 0, connections: [...servers].reduce((sum, { open }) => sum + open, 0) };
        sessions.clear();
        servers.clear();
        await new Promise((resolve) => process.nextTick(resolve));
        process.off("unhandledRejection", note).off("uncaughtException", note);
        vi.restoreAllMocks();
        vi.useRealTimers();
        expect({ ...left, unhandled }).toEqual({ timers: 0, connections: 0, unhandled: [] });
    });
}
