import dns, { type LookupAddress } from "node:dns";
import { afterEach, beforeEach, expect, test, vi, type Mock } from "vitest";
import { MTProxyTransport, SocksTransport } from "../../../../teleproto/network";
import { ProxyHost } from "../../../../teleproto/network/transport/proxy/ProxyHost";
import { hex, localProxy, outcomeOf } from "../localProxy";

const MINUTE = 60_000;
const IPV6 = "2001:db8::1";

type Answer = (error: Error | null, addresses?: LookupAddress[]) => void;

let lookup: Mock<(name: string, options: object, answer: Answer) => void>;

const addressesOf = (...ips: string[]) => ips.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

function resolveTo(...ips: string[]) {
    lookup.mockImplementation((_name, _options, answer) => (ips.length ? answer(null, addressesOf(...ips)) : answer(new Error("ENOTFOUND"))));
}

beforeEach(() => void (lookup = vi.spyOn(dns, "lookup") as never));

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const proxyHost = (host = "proxy.test", prefersIpv6 = false) => new ProxyHost({ host }, () => prefersIpv6);
const found = async (host: ProxyHost) => (await host.find()).map(({ address }) => address);
const reach = (host: ProxyHost, address?: string) => host.connect(async ({ onConnected }) => onConnected!(address));

test("the name of a proxy is asked for every five minutes and not at every connection", async () => {
    vi.useFakeTimers();
    resolveTo("10.0.0.1");
    const host = proxyHost();
    expect(await Promise.all([found(host), found(host)])).toEqual([["10.0.0.1"], ["10.0.0.1"]]);
    await reach(host);
    expect(lookup).toHaveBeenCalledTimes(1);
    resolveTo("10.0.0.2");
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([await found(host), lookup.mock.calls.length]).toEqual([["10.0.0.2"], 2]);
    host.forget();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(lookup).toHaveBeenCalledTimes(2);
});

test("a name that cannot be found any more keeps its addresses and is asked for every minute", async () => {
    vi.useFakeTimers();
    resolveTo("10.0.0.1");
    const host = proxyHost();
    await found(host);
    resolveTo();
    await vi.advanceTimersByTimeAsync(7 * MINUTE);
    expect([await found(host), lookup.mock.calls.length]).toEqual([["10.0.0.1"], 4]);
    resolveTo("10.0.0.2");
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect([await found(host), lookup.mock.calls.length]).toEqual([["10.0.0.2"], 6]);
    host.forget();
    expect(vi.getTimerCount()).toBe(0);
});

test("a name that cannot be found at first is asked for at the next attempt", async () => {
    const host = proxyHost();
    resolveTo();
    await expect(reach(host)).rejects.toMatchObject({ message: "ENOTFOUND", proxyFailed: true });
    resolveTo("10.0.0.1");
    expect(await found(host)).toEqual(["10.0.0.1"]);
    host.forget();
});

test("an address needs no question", async () => {
    vi.useFakeTimers();
    for (const address of ["10.0.0.1", IPV6]) expect(await proxyHost(address).connect(async (dial) => dial)).toEqual({ signal: undefined });
    expect([lookup.mock.calls.length, vi.getTimerCount()]).toEqual([0, 0]);
});

test("IPv4 comes first, or IPv6 for who prefers it, and before both what has worked", async () => {
    resolveTo(IPV6, "10.0.0.1", "10.0.0.2");
    const host = proxyHost();
    expect(await found(host)).toEqual(["10.0.0.1", "10.0.0.2", IPV6]);
    await reach(host, "10.0.0.2");
    expect(await found(host)).toEqual(["10.0.0.2", "10.0.0.1", IPV6]);
    expect(await found(proxyHost("proxy.test", true))).toEqual([IPV6, "10.0.0.1", "10.0.0.2"]);
});

test("an address that did not answer is tried after the others, also the one that worked before", async () => {
    resolveTo("10.0.0.1", "10.0.0.2", IPV6);
    const host = proxyHost();
    const fail = () => host.connect(() => Promise.reject(new Error("no answer in time"))).catch(() => found(host));
    expect(await fail()).toEqual(["10.0.0.2", IPV6, "10.0.0.1"]);
    expect(await fail()).toEqual([IPV6, "10.0.0.1", "10.0.0.2"]);
    expect(await fail()).toEqual(["10.0.0.1", "10.0.0.2", IPV6]);
    await reach(host, "10.0.0.2");
    expect(await fail()).toEqual(["10.0.0.1", IPV6, "10.0.0.2"]);
});

test("a proxy that was reached keeps its place, whatever it answers", async () => {
    resolveTo("10.0.0.1", "10.0.0.2");
    const host = proxyHost();
    await expect(host.connect(async ({ onConnected }) => {
        onConnected!("10.0.0.1");
        throw new Error("login refused");
    })).rejects.toThrow("login refused");
    expect([await found(host), lookup.mock.calls.length]).toEqual([["10.0.0.1", "10.0.0.2"], 1]);
});

test("a proxy that got another name is looked for under it", async () => {
    lookup.mockImplementation((name, _options, answer) => answer(null, addressesOf(name === "old.test" ? "10.0.0.1" : "10.0.0.2")));
    const proxy = { host: "old.test" };
    const host = new ProxyHost(proxy, () => false);
    expect(await found(host)).toEqual(["10.0.0.1"]);
    proxy.host = "new.test";
    expect(await found(host)).toEqual(["10.0.0.2"]);
});

test("an attempt that is given up during the lookup blames no address", async () => {
    let answer: Answer = () => {};
    lookup.mockImplementation((_name, _options, callback) => void (answer = callback));
    const host = proxyHost();
    const attempt = new AbortController();
    const open = vi.fn();
    const connecting = host.connect(open, attempt.signal);
    attempt.abort(new Error("no longer needed"));
    answer(null, addressesOf("10.0.0.1", "10.0.0.2"));
    await expect(connecting).rejects.toThrow("no longer needed");
    expect([await found(host), open.mock.calls.length, lookup.mock.calls.length]).toEqual([["10.0.0.1", "10.0.0.2"], 0, 1]);
});

test("a dial that fails does not take the addresses from another one", async () => {
    let answer: Answer = () => {};
    lookup.mockImplementation((_name, _options, callback) => void (answer = callback));
    const host = proxyHost();
    const waiting = found(host);
    host.forget();
    answer(null, addressesOf("10.0.0.1"));
    expect(await waiting).toEqual(["10.0.0.1"]);
});

test("a name forgotten while it is asked for again stays forgotten", async () => {
    vi.useFakeTimers();
    resolveTo("10.0.0.1");
    const host = proxyHost();
    await found(host);
    let answer: Answer = () => {};
    lookup.mockImplementation((_name, _options, callback) => void (answer = callback));
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    host.forget();
    answer(null, addressesOf("10.0.0.2"));
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect([lookup.mock.calls.length, vi.getTimerCount()]).toEqual([2, 0]);
});

test("a proxy is reached at the first of its addresses that lets us in", async () => {
    for (const prefersIpv6 of [false, true]) {
        const { address, heard } = await localProxy(hex("0500"), hex("05000001000000000000"));
        resolveTo("::1", "127.0.0.1");
        const route = new SocksTransport({ host: "localhost", port: address.port, version: 5 }).resolve(undefined, () => prefersIpv6);
        expect(await outcomeOf(route)).toBe("open");
        expect(heard).toHaveLength(2);
        await route.release!();
    }
});

test("a proxy that cannot be reached is looked up again", async () => {
    resolveTo("127.0.0.1");
    const route = new MTProxyTransport({ host: "localhost", port: 1, secret: "00".repeat(16) }).resolve();
    for (let i = 0; i < 2; i++) expect(await outcomeOf(route, "localhost", 1)).toMatchObject({ code: "ECONNREFUSED" });
    expect(lookup).toHaveBeenCalledTimes(2);
});

test("a route that is released asks for no more names", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { address } = await localProxy();
    lookup.mockClear();
    resolveTo("127.0.0.1");
    const route = new MTProxyTransport({ host: "localhost", port: address.port, secret: "00".repeat(16) }).resolve();
    expect(await outcomeOf(route, "localhost", address.port)).toBe("open");
    expect(vi.getTimerCount()).toBe(1);
    await route.release!();
    expect([lookup.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0]);
});
