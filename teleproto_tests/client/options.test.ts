import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { TelegramClient } from "../../teleproto";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { PromisedNetSockets } from "../../teleproto/extensions";
import { Logger } from "../../teleproto/extensions/Logger";
import { ConnectionTCPFull, TcpTransport } from "../../teleproto/network";
import { ConnectionTCPMTProxyAbridged } from "../../teleproto/compat/network/connection/TCPMTProxy";
import { MemorySession, StoreSession } from "../../teleproto/sessions";

const transport = new TcpTransport();
const proxy = { socksType: 5, ip: "10.0.0.8", port: 1080 } as const;
const quiet = () => new Logger("none" as never);

function made(params: TelegramClientParams = {}, { session = new MemorySession(), apiId = 1, apiHash = "hash" }: { session?: any; apiId?: number; apiHash?: string } = {}) {
    return new TelegramClient(session, apiId, apiHash, { baseLogger: quiet(), ...params });
}

test("a client that cannot work is refused at once, for the first reason that a program can change", () => {
    const wrongPolling = { channelPollInterval: 0, channelGapBackfill: -1 };
    const wrongConnection = { connection: {} as never };
    const reasons: [string, () => unknown][] = [
        ["Your API ID or Hash cannot be empty or undefined", () => made(wrongPolling, { apiId: 0, session: {} })],
        ["Your API ID or Hash cannot be empty or undefined", () => made({}, { apiHash: "" })],
        ["Only StringSession and StoreSessions are supported currently", () => made(wrongPolling, { session: {} })],
        ["Only StringSession and StoreSessions are supported currently", () => made(wrongPolling, { session: "" })],
        ["channelPollInterval must be a positive safe integer", () => made({ ...wrongPolling, ...wrongConnection })],
        ["channelPollRequestInterval must be a positive safe integer", () => made({ channelPollRequestInterval: 1.5 })],
        ["channelPollConcurrency must be a positive safe integer", () => made({ channelPollConcurrency: undefined })],
        ["channelGapBackfill must be a non-negative safe integer", () => made({ channelGapBackfill: -1, ...wrongConnection })],
        ["Connection should be a class not an instance", () => made({ ...wrongConnection, proxy, transport })],
        ["Pass either transport or proxy, not both", () => made({ proxy, transport, networkSocket: PromisedNetSockets })],
        ["transport replaces networkSocket: pass only transport", () => made({ transport, networkSocket: PromisedNetSockets })],
    ];
    for (const [reason, make] of reasons) expect(make).toThrow(reason);
});

test("options left out have defaults, those given as undefined have none", () => {
    const kept = ({ _timeout, _requestRetries, _connectionRetries, _reconnectRetries, _autoReconnect, _catchUp, _sequentialUpdates, _securityChecks, floodSleepThreshold }: TelegramClient) =>
        [_timeout, _requestRetries, _connectionRetries, _reconnectRetries, _autoReconnect, _catchUp, _sequentialUpdates, _securityChecks, floodSleepThreshold];
    expect(kept(made())).toEqual([10, 5, Infinity, Infinity, true, true, false, true, 60]);
    expect(kept(made({ timeout: undefined, reconnectRetries: undefined, autoReconnect: undefined }))).toEqual([undefined, 5, Infinity, undefined, undefined, true, false, true, 60]);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const withoutOptions = new TelegramClient(new MemorySession(), 1, "hash", undefined as never);
    expect(kept(withoutOptions)).toEqual(kept(made()));
    vi.restoreAllMocks();
});

test("the name of a session opens a stored one", () => {
    const folder = mkdtempSync(join(tmpdir(), "teleproto-"));
    expect(made({}, { session: join(folder, "account") }).session).toBeInstanceOf(StoreSession);
    rmSync(folder, { recursive: true });
});

test("old ways to reach Telegram still work and say what replaces them", () => {
    const logger = quiet();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const old = made({ baseLogger: logger, networkSocket: PromisedNetSockets, connection: ConnectionTCPMTProxyAbridged });
    expect([old.networkSocket, old._transport.connection.name]).toEqual([PromisedNetSockets, "ConnectionTCPObfuscated"]);
    expect(warn.mock.calls.flat()).toEqual([expect.stringContaining("remove the connection option"), expect.stringContaining("networkSocket is deprecated")]);
    expect([made({ connection: ConnectionTCPFull })._transport.connection, made().networkSocket]).toEqual([ConnectionTCPFull, undefined]);
});

test("the longest sleep in a flood is a day", () => {
    const client = made();
    const thresholds = [30, 1e9, Number.NaN].map((seconds) => {
        client.floodSleepThreshold = seconds;
        return client._floodSleepThreshold;
    });
    expect(thresholds).toEqual([30, 86_400, 0]);
});
