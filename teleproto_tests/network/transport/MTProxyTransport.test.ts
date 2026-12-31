import { expect, test } from "vitest";
import { Logger } from "../../../teleproto/extensions/Logger";
import { ConnectionTCPAbridged, MTProxyTransport } from "../../../teleproto/network";
import { parseProxySecret, readProxySecret } from "../../../teleproto/network/transport/MTProxyTransport";

const KEY = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const PADDED = Buffer.concat([Buffer.from([0xdd]), KEY]);
const HIDDEN = Buffer.concat([Buffer.from([0xee]), KEY, Buffer.from("example.com")]);
const PROXY = { host: "proxy.test", port: 8443 };

test.each([
    [KEY, { key: KEY, padded: false }],
    [PADDED, { key: KEY, padded: true }],
    [HIDDEN, { key: KEY, padded: true, fakeTlsDomain: Buffer.from("example.com") }],
])("a secret is the same however it is written", (raw, secret) => {
    const texts = [raw.toString("hex"), raw.toString("hex").toUpperCase(), raw.toString("base64"), raw.toString("base64url"), raw.toString("base64").replace(/=/g, "")];
    for (const text of texts) expect(parseProxySecret(text)).toEqual(secret);
    expect(readProxySecret(raw)).toEqual(secret);
});

test.each([
    ["", "wrong proxy secret"],
    ["no secret!", "wrong proxy secret"],
    [KEY.subarray(1).toString("hex"), "wrong proxy secret"],
    [`cc${KEY.toString("hex")}`, "unsupported proxy secret"],
    [`dd${KEY.toString("hex")}00`, "unsupported proxy secret"],
    [`ee${KEY.toString("hex")}`, "unsupported proxy secret"],
    [`ee${KEY.toString("hex")}${"61".repeat(183)}`, "too long secret"],
])("a secret that is none is refused: %s", (secret, message) => {
    expect(() => parseProxySecret(secret)).toThrow(message);
    expect(() => new MTProxyTransport({ ...PROXY, secret }).resolve()).toThrow(message);
});

test.each([
    [KEY, false, false],
    [PADDED, true, false],
    [HIDDEN, true, true],
])("all connections go to the proxy, which picks the framing", (raw, padded, tunnel) => {
    const route = new MTProxyTransport({ ...PROXY, secret: raw.toString("hex") }).resolve();
    expect(route).toMatchObject({ clientProxy: { address: PROXY.host, port: PROXY.port }, tunnel });
    const connection = new route.connection({ ip: "149.154.167.51", port: 443, dcId: 2, loggers: new Logger(), socket: route.socket });
    expect([connection.ip, connection.port, connection.usesRandomPadding, connection.clone().ip]).toEqual([PROXY.host, PROXY.port, padded, PROXY.host]);
});

test("a framing of the program does not go with a proxy that has its own", () => {
    const transport = new MTProxyTransport({ ...PROXY, secret: KEY.toString("hex") });
    expect(() => transport.resolve(ConnectionTCPAbridged)).toThrow("remove the connection option");
});
