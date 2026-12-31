import { expect, test } from "vitest";
import { TelegramClient } from "../../teleproto";
import { ConnectionTCPFull, MTProxyTransport, type DcAddress } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";

const address = (ipAddress: string, fields: Partial<DcAddress> = {}): DcAddress => ({ id: 2, ipAddress, port: 443, ...fields });

function clientWith(options: ConstructorParameters<typeof TelegramClient>[3]) {
    const client = new TelegramClient(new MemorySession(), 1, "hash", options);
    client._log.setLevel("none" as never);
    return client;
}

test("the address tells a test server also without the option", () => {
    const isTest = (testServers: boolean, ipAddress: string) => clientWith({ testServers })._createConnection(address(ipAddress)).testServers;
    expect([isTest(false, "149.154.167.40"), isTest(false, "149.154.167.51"), isTest(false, "10.0.0.2")]).toEqual([true, false, false]);
    expect([isTest(true, "149.154.167.40"), isTest(true, "149.154.167.51"), isTest(true, "10.0.0.2")]).toEqual([true, false, true]);
});

test("a connection names its data center, and the media servers of it by the negative number", () => {
    const client = clientWith({});
    const numberAt = (fields: Partial<DcAddress>, dcId?: number) => client._createConnection(address("10.0.0.2", fields), dcId).dcId;
    expect([numberAt({}), numberAt({ mediaOnly: true }), numberAt({ mediaOnly: true }, 4)]).toEqual([2, -2, -4]);
});

test("an address with a secret has a framing of its own, unless a proxy that has one is in between", () => {
    const secret = Buffer.alloc(16, 1);
    const framingOf = (client: TelegramClient, fields: Partial<DcAddress>) => client._createConnection(address("10.0.0.2", fields)).constructor;
    const direct = clientWith({ connection: ConnectionTCPFull });
    const proxied = clientWith({ transport: new MTProxyTransport({ host: "10.0.0.9", port: 443, secret: "02".repeat(16) }) });
    expect([framingOf(direct, {}) === ConnectionTCPFull, framingOf(direct, { secret }) === ConnectionTCPFull]).toEqual([true, false]);
    expect(framingOf(proxied, { secret })).toBe(proxied._transport.connection);
});
