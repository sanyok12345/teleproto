import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import type { DcAddress } from "../../../../teleproto/network/dc/addresses/builtInAddresses";
import { DcAddressBook, type DcAddressBookOptions } from "../../../../teleproto/network/dc/addresses/DcAddressBook";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Option = Partial<ConstructorParameters<typeof Api.DcOption>[0]> & { ip: string };

const TELEGRAM_ITSELF: Option = { id: 3, ip: "149.154.175.100" };

function book(named: Option[] = [], env: Partial<DcAddressBookOptions> = {}, isTelegram = true) {
    const addresses = new DcAddressBook({ testServers: false, webSocket: false, proxied: false, ipv6: () => false, ...env });
    const options = named.length && isTelegram ? [...named, TELEGRAM_ITSELF] : named;
    addresses.setOptions(options.map(({ ip, ...rest }) => new Api.DcOption({ id: 2, port: 443, ipAddress: ip, ipv6: ip.includes(":"), ...rest })));
    return addresses;
}

const name = ({ ipAddress, port }: DcAddress) => `${ipAddress}:${port}`;

function triedWhileAllFail(addresses: DcAddressBook, count: number, media = false, saved?: DcAddress) {
    return Array.from({ length: count }, () => {
        const { address, health } = addresses.pick(2, media, { first: saved });
        health.failed();
        vi.advanceTimersByTime(1);
        return name(address);
    });
}

const IPV6 = "2001:067c:04e8:f002:0000:0000:0000:000a";

test("a data center is known by all its addresses and ports before Telegram has named any", () => {
    const [first, second] = triedWhileAllFail(book(), 2).map((address) => address.split(":")[0]);
    expect([first, second].sort()).toEqual(["149.154.167.51", "95.161.76.100"]);
    const addresses = book();
    const list = triedWhileAllFail(addresses, 10);
    const [one, other] = list.map((address) => address.split(":")[0]);
    const ipv4 = [443, 80, 5222].flatMap((port) => [`${one}:${port}`, `${other}:${port}`]);
    expect(list).toEqual([...ipv4, `${IPV6}:443`, `${IPV6}:80`, `${IPV6}:5222`, ipv4[0]]);
});

test("the addresses Telegram names come first, in the order its own apps use", () => {
    const options = [
        { ip: "10.0.0.1" },
        { ip: "10.0.0.2", static: true },
        { ip: "10.0.0.3", tcpoOnly: true },
        { ip: "10.0.0.4", mediaOnly: true },
        { ip: "2001:db8::5" },
        { ip: "10.0.0.6", port: 5222 },
        { ip: "10.0.0.8", id: 4 },
        { ip: "10.0.0.7", tcpoOnly: true, secret: Buffer.from("dd000102030405060708090a0b0c0d0e0f", "hex") },
        { ip: "10.0.0.9", secret: Buffer.from("beef", "hex") },
    ];
    const list = triedWhileAllFail(book(options, { obfuscated: true }), 6);
    expect(list.slice(0, 4)).toEqual(["10.0.0.7:443", "10.0.0.3:443", "10.0.0.1:443", "10.0.0.6:5222"]);
    expect(list[4]).toMatch(/^(149\.154\.167\.51|95\.161\.76\.100):443$/);
    expect(triedWhileAllFail(book(options), 9)).toEqual(["10.0.0.1:443", "10.0.0.6:5222", ...Array(6).fill(expect.stringMatching(/^(149|95)\./)), "2001:db8::5:443"]);
});

test("an account that lives on test servers or on other ones never leaves them", () => {
    for (const ip of ["149.154.167.40", "10.0.0.1"]) expect(triedWhileAllFail(book([{ ip }], {}, false), 3)).toEqual(Array(3).fill(`${ip}:443`));
    expect(triedWhileAllFail(book([{ ip: "149.154.167.40" }], { testServers: true }, false), 3)).toEqual(["149.154.167.40:443", "149.154.167.40:80", "149.154.167.40:5222"]);
    expect(book([{ ip: "10.0.0.1" }], {}, false).resolve(4).ipAddress).toBe("149.154.167.91");
});

test("accounts spread over equal addresses as in Telegram's own apps", () => {
    const options = ["10.0.0.1", "10.0.0.2", "10.0.0.3", "149.154.167.51", "95.161.76.100"].map((ip) => ({ ip }));
    const order = (accountId?: string) => triedWhileAllFail(book(options, { accountId: () => (accountId ? bigInt(accountId) : undefined) }), 5).map((address) => address.split(":")[0]);
    expect(order()).toEqual(["10.0.0.1", "95.161.76.100", "10.0.0.3", "149.154.167.51", "10.0.0.2"]);
    expect(order("777000")).toEqual(["10.0.0.1", "10.0.0.2", "149.154.167.51", "95.161.76.100", "10.0.0.3"]);
    expect(order("7654321098")).toEqual(["95.161.76.100", "10.0.0.2", "149.154.167.51", "10.0.0.1", "10.0.0.3"]);
});

test("an address with a secret keeps it and is named to nobody who would lose it", () => {
    const secret = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
    const addresses = book([{ ip: "10.0.0.1", tcpoOnly: true, secret }, { ip: "10.0.0.2" }], { obfuscated: true });
    expect([addresses.pick(2).address.secret, addresses.resolve(2).ipAddress]).toEqual([secret, "10.0.0.2"]);
    expect(book([{ ip: "10.0.0.1", secret }], { obfuscated: true }, false).resolve(2).ipAddress).toBe("10.0.0.1");
});

test("a failed address waits until the others have failed as well", () => {
    const addresses = book([{ ip: "10.0.0.1" }, { ip: "10.0.0.3" }], {}, false);
    const pick = () => addresses.pick(2);
    const [first, second] = [pick(), (pick().health.failed(), pick())];
    expect([name(first.address), name(second.address)]).toEqual(["10.0.0.1:443", "10.0.0.3:443"]);
    vi.advanceTimersByTime(1000);
    second.health.failed();
    expect(name(pick().address)).toBe("10.0.0.1:443");
    pick().health.checking();
    expect(name(pick().address)).toBe("10.0.0.3:443");
    pick().health.checking();
    expect(name(pick().address)).toBe("10.0.0.1:443");
    second.health.worked();
    expect(name(pick().address)).toBe("10.0.0.3:443");
});

test("for ten seconds after a failure no address is trusted", () => {
    const addresses = book([{ ip: "10.0.0.1", mediaOnly: true }, { ip: "10.0.0.3", mediaOnly: true }]);
    const trust = () => !addresses.pick(2, true).needsCheck;
    expect(trust()).toBe(true);
    addresses.pick(2, true).health.failed();
    expect(trust()).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(trust()).toBe(true);
    addresses.pick(2, true).health.failed();
    vi.advanceTimersByTime(60_000);
    expect(trust()).toBe(false);
});

test("the ways to write an IPv6 address share what is known about it", () => {
    const addresses = book([{ ip: "2001:67c:4e8:f002::a" }], { ipv6: () => true });
    expect(triedWhileAllFail(addresses, 3)).toEqual(["2001:67c:4e8:f002::a:443", `${IPV6}:80`, `${IPV6}:5222`]);
});

test("files come from the addresses that serve only files, and from others while none of those can be reached", () => {
    const addresses = book([{ ip: "10.0.0.1" }, { ip: "10.0.1.1", mediaOnly: true }], {}, false);
    const pick = () => addresses.pick(2, true);
    const server = () => name(pick().address);
    expect([name(addresses.resolve(2)), server(), addresses.resolve(2, true).mediaOnly]).toEqual(["10.0.0.1:443", "10.0.1.1:443", true]);
    pick().health.worked();
    pick().health.failed();
    expect(server()).toBe("10.0.1.1:443");
    pick().health.failed();
    expect(server()).toBe("10.0.0.1:443");
    vi.advanceTimersByTime(10_000);
    expect(server()).toBe("10.0.1.1:443");
});

test("a SOCKS proxy is asked for the addresses meant for proxies", () => {
    const options = [{ ip: "10.0.0.1" }, { ip: "10.0.0.2", static: true }, { ip: "2001:db8::5" }];
    expect(triedWhileAllFail(book(options, { proxied: true }), 2)).toEqual(["10.0.0.2:443", "10.0.0.2:443"]);
    expect(triedWhileAllFail(book(options.slice(2), { proxied: true }), 7).some((address) => address.startsWith("2001"))).toBe(false);
});

test("IPv6 is left alone while an IPv4 address may still work", () => {
    const addresses = book([{ ip: "10.0.0.1" }, { ip: "10.0.0.2" }, { ip: "2001:db8::5" }]);
    const picked = Array.from({ length: 12 }, () => {
        const { address, health } = addresses.pick(2);
        health.checking();
        return address.ipAddress;
    });
    expect(picked.some((ip) => ip.includes(":"))).toBe(false);
});

test("who prefers IPv6 gets IPv4 only when no IPv6 address can be reached", () => {
    const addresses = book([{ ip: "10.0.0.1" }, { ip: "2001:db8::5" }], { ipv6: () => true });
    const ipv6 = ["2001:db8::5:443", `${IPV6}:443`, `${IPV6}:80`, `${IPV6}:5222`];
    expect(triedWhileAllFail(addresses, 5)).toEqual([...ipv6, "10.0.0.1:443"]);
});

test("the saved address comes first until Telegram has named others", () => {
    const own = { id: 2, ipAddress: "10.0.0.7", port: 8443 };
    const builtIn = { id: 2, ipAddress: "149.154.167.51", port: 80 };
    const first = (saved: DcAddress, options?: Option[]) => triedWhileAllFail(book(options), 1, false, saved)[0];
    expect([first(own), first(builtIn)]).toEqual(["10.0.0.7:8443", "149.154.167.51:80"]);
    const named = [{ ip: "10.0.0.1" }];
    expect([first(own, named), first(builtIn, named)]).toEqual(["10.0.0.7:8443", "10.0.0.1:443"]);
    expect(first({ ...own, id: 4 })).not.toBe("10.0.0.7:8443");
});

test("a saved address that fails comes back with its port when the others have failed", () => {
    const saved = { id: 2, ipAddress: "10.0.0.7", port: 8443 };
    const list = triedWhileAllFail(book(), 11, false, saved);
    expect([list[0], list[10], new Set(list).size]).toEqual(["10.0.0.7:8443", "10.0.0.7:8443", 10]);
});

test("an address that only the program knows comes back at once when it is lost, and after ten seconds when it cannot be reached", () => {
    const own = { id: 2, ipAddress: "10.0.0.7", port: 8443 };
    const addresses = book([{ ip: "10.0.0.1" }]);
    const pick = () => addresses.pick(2, false, { first: own });
    const isOwn = () => pick().address === own;
    pick().health.worked();
    pick().health.failed();
    expect([isOwn(), pick().needsCheck]).toEqual([true, true]);
    pick().health.failed();
    expect(isOwn()).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(isOwn()).toBe(true);
    pick().health.failed(true);
    expect(isOwn()).toBe(true);
});

test("an address that Telegram names as well comes first only if the program insists on it", () => {
    const first = { id: 2, ipAddress: "10.0.0.2", port: 443 };
    const chosen = (isOwn: boolean) => book([{ ip: "10.0.0.1", tcpoOnly: true }, { ip: "10.0.0.2" }], { obfuscated: true }).pick(2, false, { first, isOwn }).address.ipAddress;
    expect([chosen(false), chosen(true)]).toEqual(["10.0.0.1", "10.0.0.2"]);
});

test("a content server has addresses of its own", () => {
    const addresses = book([{ id: 203, ip: "10.0.2.1", cdn: true }, { id: 203, ip: "10.0.2.2", cdn: true }]);
    const first = addresses.pick(203);
    first.health.failed();
    expect([first.address.ipAddress, addresses.resolve(203).ipAddress].sort()).toEqual(["10.0.2.1", "10.0.2.2"]);
    expect([addresses.isCdn(203), addresses.isCdn(2)]).toEqual([true, false]);
});

test("over WebSocket a data center has one host, for files too", () => {
    const addresses = book([{ ip: "10.0.0.1" }], { webSocket: true });
    expect(triedWhileAllFail(addresses, 2, true)).toEqual(["venus.web.telegram.org:443", "venus.web.telegram.org:443"]);
});

test("the test servers have the same ports", () => {
    const addresses = book([], { testServers: true });
    expect(triedWhileAllFail(addresses, 4)).toEqual(["149.154.167.40:443", "149.154.167.40:80", "149.154.167.40:5222", "2001:067c:04e8:f002:0000:0000:0000:000e:443"]);
});

test("an address is found among those Telegram has named, or among the built-in ones", () => {
    const address = (ipAddress: string) => expect.objectContaining({ id: 2, ipAddress, port: 443 });
    expect([book([{ ip: "10.0.0.1" }]).lookup(2), book().lookup(2), book().seed(2), book().seed(2, true)]).toEqual([address("10.0.0.1"), undefined, address("149.154.167.51"), address(IPV6)]);
    expect(() => book().resolve(7)).toThrow("Cannot find the DC with the ID of 7");
});
