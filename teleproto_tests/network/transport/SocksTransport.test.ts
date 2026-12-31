import net from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { PromisedNetSockets } from "../../../teleproto/compat/extensions/PromisedNetSockets";
import { ProxyRejectedError } from "../../../teleproto/errors";
import { SocksTransport, type SocksTransportOptions } from "../../../teleproto/network";
import { openSocksTunnel } from "../../../teleproto/network/transport/SocksTransport";
import { hex, last, listen, localProxy, outcomeOf } from "./localProxy";

const GREETED = hex("0500");
const ASKED_FOR_LOGIN = hex("0502");
const LOGGED_IN = hex("0100");
const OPENED = hex("05 00 00 01 00000000 0000");
const TO_IPV4 = "05010001 959aa733 01bb";
const LOGIN = { username: "joe", password: "pass" };

afterEach(() => void vi.useRealTimers());

type Address = { host: string; port: number };

const socks = (address: Address, options: Partial<SocksTransportOptions> = {}) => new SocksTransport({ ...address, version: 5, ...options }).resolve();

test.each([
    ["without a login", {}, [GREETED, OPENED], ["050100", TO_IPV4]],
    ["that wants the login", LOGIN, [ASKED_FOR_LOGIN, LOGGED_IN, OPENED], ["05020002", "01 03 6a6f65 04 70617373", TO_IPV4]],
    ["that does not want the login", LOGIN, [GREETED, OPENED], ["05020002", TO_IPV4]],
    ["that knows a password without a name", { password: "pass" }, [ASKED_FOR_LOGIN, LOGGED_IN, OPENED], ["05020002", "01 00 04 70617373", TO_IPV4]],
])("the words for a SOCKS5 proxy %s", async (_name, options, answers, words) => {
    const { address, heard } = await localProxy(...answers);
    expect(await outcomeOf(socks(address, options))).toBe("open");
    expect(heard).toEqual(words.map(hex));
});

test.each([
    ["2001:67c:4e8:f002::a", "04 2001067c04e8f002000000000000000a"],
    ["2001:067c:04e8:f002:0000:0000:0000:000a", "04 2001067c04e8f002000000000000000a"],
    ["::ffff:149.154.167.51", "04 00000000000000000000ffff959aa733"],
    ["dc.test", "03 07 64632e74657374"],
])("a SOCKS5 proxy is asked for %s", async (target, words) => {
    const { address, heard } = await localProxy(GREETED, OPENED);
    expect(await outcomeOf(socks(address), target)).toBe("open");
    expect(heard[1]).toEqual(hex(`050100 ${words} 01bb`));
});

test.each([
    ["149.154.167.51", "959aa733 6a6f65 00"],
    ["dc.test", "00000001 6a6f65 00 64632e74657374 00"],
    ["2001:67c:4e8:f002::a", `00000001 6a6f65 00 ${Buffer.from("2001:67c:4e8:f002::a").toString("hex")} 00`],
])("a SOCKS4 proxy is asked for %s", async (target, words) => {
    const { address, heard } = await localProxy(hex("005a000000000000"));
    expect(await outcomeOf(socks(address, { version: 4, username: "joe" }), target)).toBe("open");
    expect(heard).toEqual([hex(`0401 01bb ${words}`)]);
});

test.each([
    ["an IPv6 address", `05 00 00 04 ${"00".repeat(16)} 0000`],
    ["a name", "05 00 00 03 03 616263 0000"],
])("the answer of a SOCKS5 proxy may contain %s", async (_kind, answer) => {
    const { address } = await localProxy(GREETED, hex(answer));
    expect(await outcomeOf(socks(address))).toBe("open");
});

test("an answer may come byte by byte", async () => {
    const pieces = [...GREETED, ...OPENED].map((byte) => Buffer.from([byte]));
    const address = await listen(async (socket) => {
        for (const piece of pieces) {
            socket.write(piece);
            await new Promise((resolve) => setTimeout(resolve, 1));
        }
    });
    expect(await outcomeOf(socks(address))).toBe("open");
});

test.each([
    ["the login is refused", 5, [ASKED_FOR_LOGIN, hex("0101")], "rejected the credentials", true],
    ["the login is of an unknown kind", 5, [hex("05ff")], "unknown kind of login", true],
    ["the answer is of another version", 5, [hex("0400")], "does not speak SOCKS5", true],
    ["the proxy hangs up", 5, [last()], "closed the connection", true],
    ["the server cannot be reached", 5, [GREETED, hex("05 04 00 01 00000000 0000")], "did not connect to 149.154.167.51:443: host unreachable", false],
    ["the code is unknown", 5, [GREETED, hex("05 63 00 01 00000000 0000")], "code 99", false],
    ["the proxy hangs up after half an answer", 5, [GREETED, last(hex("0500"))], "closed the connection", false],
    ["the proxy stops after half an answer", 5, [GREETED, hex("0500")], "did not answer within", false],
    ["the answer has another version", 5, [GREETED, hex("04 00 00 01 00000000 0000")], "version 4", false],
    ["more than the answer comes", 5, [GREETED, Buffer.concat([OPENED, hex("aa")])], "too much data", false],
    ["a SOCKS4 proxy refuses", 4, [hex("005b000000000000")], "SOCKS4 proxy 127.0.0.1", false],
] as const)("no tunnel: %s", async (_name, version, answers, message, hasProxyFailed) => {
    const { address } = await localProxy(...answers);
    const outcome = await outcomeOf(socks(address, { version, ...LOGIN, timeout: 0.2 }));
    expect(outcome).toMatchObject({ message: expect.stringContaining(message) });
    expect([(outcome as { proxyFailed?: boolean }).proxyFailed ?? false, outcome instanceof ProxyRejectedError]).toEqual([hasProxyFailed, message.includes("credentials")]);
});

test("a proxy that does not listen has failed itself", async () => {
    expect(await outcomeOf(socks({ host: "127.0.0.1", port: 1 }))).toMatchObject({ code: "ECONNREFUSED", proxyFailed: true });
});

test("a name or a password has room for 255 bytes", async () => {
    const { address, heard } = await localProxy(ASKED_FOR_LOGIN, LOGGED_IN, OPENED);
    const long = "x".repeat(255);
    expect(await outcomeOf(socks(address, { username: long, password: long }))).toBe("open");
    expect(heard[1]).toHaveLength(513);
    const { address: another } = await localProxy(ASKED_FOR_LOGIN);
    expect(await outcomeOf(socks(another, { username: `${long}x` }))).toMatchObject({ message: expect.stringContaining("255 bytes") });
});

test("a silent proxy has ten seconds, or as long as the program says", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { address, heard } = await localProxy();
    const ended = vi.fn();
    const attempt = outcomeOf(socks(address)).then(ended);
    while (!heard.length) await new Promise(setImmediate);
    await vi.advanceTimersByTimeAsync(9_999);
    await new Promise(setImmediate);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await attempt;
    expect(ended.mock.calls[0][0].message).toMatch(/^Proxy connection timed out: 127\.0\.0\.1:\d+ did not answer within 10s$/);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    expect(await outcomeOf(socks(address, { timeout: 0.05 }))).toMatchObject({ message: expect.stringContaining("within 0.05s") });
});

test("a program may give its proxy another host while it runs", async () => {
    const { address } = await localProxy(GREETED, OPENED);
    const options = { host: "127.0.0.2", port: address.port, version: 5 as const };
    const route = new SocksTransport(options).resolve();
    options.host = address.host;
    expect(await outcomeOf(route)).toBe("open");
});

test("the socket class and the function from before still go through a proxy", async () => {
    const { address, heard } = await localProxy(GREETED, OPENED);
    const old = new PromisedNetSockets({ ip: address.host, port: address.port, socksType: 5 });
    await old.connect(443, "149.154.167.51");
    await old.close();
    const { socket } = await openSocksTunnel({ ...address, version: 5 }, "149.154.167.51", 443);
    expect(socket).toBeInstanceOf(net.Socket);
    socket.destroy();
    expect(heard).toEqual([hex("050100"), hex(TO_IPV4), hex("050100"), hex(TO_IPV4)]);
});

test("a program that takes the tunnel misses nothing, however late it listens", async () => {
    const { address } = await localProxy(GREETED, OPENED, "first ", "second");
    const { socket } = await openSocksTunnel({ ...address, version: 5 }, "149.154.167.51", 443);
    socket.write("a");
    await new Promise((resolve) => setTimeout(resolve, 20));
    socket.write("b");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const heard: string[] = [];
    socket.on("data", (words) => heard.push(String(words)));
    await vi.waitFor(() => expect(heard.join("")).toBe("first second"));
    socket.destroy();
});
