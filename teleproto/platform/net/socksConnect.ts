import { isIP, type Socket } from "node:net";
import { Buffer } from "../buffer";
import { openSocket } from "./openSocket";
import { ProxyPeer } from "./ProxyPeer";
import type { SocksConnectOptions } from "./types";

const enum Login { None = 0, Password = 2 }
const enum AddressType { IPv4 = 1, Name = 3, IPv6 = 4 }
const SOCKS4_GRANTED = 90;
const SOCKS5_REFUSALS = [
    "general failure",
    "not allowed by its rules",
    "network unreachable",
    "host unreachable",
    "connection refused",
    "time to live expired",
    "command not supported",
    "address type not supported",
];

function portBytes(port: number): Buffer {
    return Buffer.from([port >> 8, port & 0xff]);
}

function ipv4Bytes(address: string): Buffer {
    return Buffer.from(address.split(".").map(Number));
}

function ipv6Bytes(address: string): Buffer {
    const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
    const [left, right = []] = canonical.split("::").map((half) => half.split(":").filter(Boolean));
    const zeros = new Array<string>(8 - left.length - right.length).fill("0");
    return Buffer.from([...left, ...zeros, ...right].map((group) => group.padStart(4, "0")).join(""), "hex");
}

function sized(text: string): Buffer {
    const bytes = Buffer.from(text);
    if (bytes.length > 255) throw new Error("SOCKS5 has no room for a name or a password of more than 255 bytes");
    return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

function socks5Address(host: string): Buffer {
    const family = isIP(host);
    if (family === 4) return Buffer.concat([Buffer.from([AddressType.IPv4]), ipv4Bytes(host)]);
    if (family === 6) return Buffer.concat([Buffer.from([AddressType.IPv6]), ipv6Bytes(host)]);
    return Buffer.concat([Buffer.from([AddressType.Name]), sized(host)]);
}

function refusal({ version, host, port, destination }: SocksConnectOptions, reason: string): Error {
    return new Error(`SOCKS${version} proxy ${host}:${port} did not connect to ${destination.host}:${destination.port}: ${reason}`);
}

async function logIn(proxy: ProxyPeer, options: SocksConnectOptions) {
    const { host, port, username = "", password = "" } = options;
    const logins = username || password ? [Login.None, Login.Password] : [Login.None];
    proxy.write(Buffer.from([5, logins.length, ...logins]));
    const [version, login] = await proxy.read(2);
    if (version !== 5) throw new Error(`${host}:${port} does not speak SOCKS5`);
    if (login === Login.None) return;
    if (login !== Login.Password) throw new Error(`SOCKS5 proxy ${host}:${port} wants an unknown kind of login`);
    proxy.write(Buffer.concat([Buffer.from([1]), sized(username), sized(password)]));
    const [, status] = await proxy.read(2);
    if (status) throw options.loginError?.() ?? new Error("SOCKS5 authentication failed");
}

async function openSocks5(proxy: ProxyPeer, options: SocksConnectOptions) {
    const { host, port } = options.destination;
    proxy.write(Buffer.concat([Buffer.from([5, 1, 0]), socks5Address(host), portBytes(port)]));
    const [version, code, , type] = await proxy.read(4);
    if (version !== 5) throw refusal(options, `an answer in version ${version}`);
    if (code) throw refusal(options, SOCKS5_REFUSALS[code - 1] ?? `code ${code}`);
    const addressLength = type === AddressType.Name ? (await proxy.read(1))[0] : type === AddressType.IPv6 ? 16 : 4;
    await proxy.read(addressLength + 2);
}

async function openSocks4(proxy: ProxyPeer, options: SocksConnectOptions) {
    const { username = "", destination: { host, port } } = options;
    const isIPv4 = isIP(host) === 4;
    const address = isIPv4 ? ipv4Bytes(host) : Buffer.from([0, 0, 0, 1]);
    const names = isIPv4 ? `${username}\0` : `${username}\0${host}\0`;
    proxy.write(Buffer.concat([Buffer.from([4, 1]), portBytes(port), address, Buffer.from(names)]));
    const [, code] = await proxy.read(8);
    if (code !== SOCKS4_GRANTED) throw refusal(options, `code ${code}`);
}

export function socksConnect(options: SocksConnectOptions): Promise<Socket> {
    const { version, host, port, timeoutMs } = options;
    const timeoutError = () => new Error(`Proxy connection timed out: ${host}:${port} did not answer within ${timeoutMs / 1000}s`);
    return openSocket({ timeoutError, ...options }, async (socket) => {
        const proxy = new ProxyPeer(socket);
        if (version === 5) await logIn(proxy, options);
        options.onAccepted?.();
        await (version === 5 ? openSocks5(proxy, options) : openSocks4(proxy, options));
        proxy.assertNothingUnread();
        return socket;
    });
}
