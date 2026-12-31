import { afterEach, expect, test, vi } from "vitest";
import { ProxyRejectedError } from "../../../teleproto/errors";
import { HttpProxyTransport, type HttpProxyTransportOptions } from "../../../teleproto/network";
import { last, localProxy, outcomeOf } from "./localProxy";

afterEach(() => void vi.useRealTimers());

const http = (address: { host: string; port: number }, options: Partial<HttpProxyTransportOptions> = {}) => new HttpProxyTransport({ ...address, ...options }).resolve();

test.each([
    ["149.154.167.51", {}, "149.154.167.51:443", ""],
    ["149.154.167.51", { username: "" }, "149.154.167.51:443", ""],
    ["2001:067c:04e8:f002:0000:0000:0000:000a", {}, "[2001:67c:4e8:f002::a]:443", ""],
    ["149.154.167.51", { username: "joe", password: "pass" }, "149.154.167.51:443", "Proxy-Authorization: Basic am9lOnBhc3M=\r\n"],
    ["149.154.167.51", { username: "joe" }, "149.154.167.51:443", "Proxy-Authorization: Basic am9lOg==\r\n"],
    ["149.154.167.51", { password: "pass" }, "149.154.167.51:443", "Proxy-Authorization: Basic OnBhc3M=\r\n"],
])("the words for a proxy in front of %s with %o", async (target, options, host, login) => {
    const { address, heard } = await localProxy("HTTP/1.1 200 OK\r\n\r\n");
    expect(await outcomeOf(http(address, options), target)).toBe("open");
    expect(heard.join("")).toBe(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n${login}\r\n`);
});

test.each([
    "HTTP/1.1 201 Created\r\n\r\n",
    "HTTP/1.0 299 Fine\r\nVia: proxy\r\n\r\n",
    "HTTP/1.1 200\n\n",
    "HTTP/1.1 200 OK\r\nno colon here\r\nBad Name: x\n\r\n",
])("a tunnel is open after %j", async (answer) => {
    const { address } = await localProxy(answer);
    expect(await outcomeOf(http(address))).toBe("open");
});

test.each([
    ["HTTP/1.1 407 Who are you\r\n", 443, "HTTP proxy refused CONNECT to 149.154.167.51:443: 407 Who are you", true],
    ["HTTP/1.1 407 Who are you\r\n", 80, "149.154.167.51:80: 407", true],
    ["HTTP/1.1 403 Forbidden\r\n", 443, "403 Forbidden", true],
    ["HTTP/1.1 403 Forbidden\r\n", 5222, "403 Forbidden", false],
    ["HTTP/1.1 302 Found\r\n", 443, "302 Found", false],
    ["HTTP/1.1 502\r\n", 443, "HTTP proxy refused CONNECT to 149.154.167.51:443: 502", false],
    ["SSH-2.0-proxy", 443, "does not speak HTTP", false],
    ["HTTP/1.1 200 OK\r\n\r\nmore", 443, "too much data", false],
])("no tunnel after %j on port %i", async (answer, port, message, isFinal) => {
    const { address } = await localProxy(answer);
    const outcome = await outcomeOf(http(address), "149.154.167.51", port);
    expect(outcome).toMatchObject({ message: expect.stringContaining(message) });
    expect(outcome instanceof ProxyRejectedError).toBe(isFinal);
});

test("a proxy that hangs up in the middle of its answer is not waited for", async () => {
    const { address } = await localProxy(last("HTTP/1.1 200 OK\r\nVia"));
    expect(await outcomeOf(http(address))).toMatchObject({ message: expect.stringContaining("closed the connection") });
});

test("a silent proxy has ten seconds, or as long as the program says", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { address, heard } = await localProxy();
    const ended = vi.fn();
    const attempt = outcomeOf(http(address)).then(ended);
    while (!heard.length) await new Promise(setImmediate);
    await vi.advanceTimersByTimeAsync(9_999);
    await new Promise(setImmediate);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await attempt;
    expect([ended.mock.calls[0][0].message, vi.getTimerCount()]).toEqual([`HTTP proxy 127.0.0.1:${address.port} did not answer within 10s`, 0]);
    vi.useRealTimers();
    expect(await outcomeOf(http(address, { timeout: 0.05 }))).toMatchObject({ message: expect.stringContaining("within 0.05s") });
});
