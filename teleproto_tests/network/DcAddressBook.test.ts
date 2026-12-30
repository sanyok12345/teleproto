import { expect, test } from "vitest";
import { Api } from "../../teleproto";
import { DcAddressBook } from "../../teleproto/network";

function book(options: { ip: string; port?: number; media?: boolean; cdn?: boolean }[] = [], ipv6 = false) {
    const addresses = new DcAddressBook({ testServers: false, webSocket: false, proxied: false, ipv6: () => ipv6 });
    addresses.setOptions(
        options.map(({ ip, port = 443, media, cdn }) => new Api.DcOption({ id: 2, ipAddress: ip, port, mediaOnly: media, cdn, ipv6: ip.includes(":") }))
    );
    return addresses;
}

test("the address that failed least often comes next", () => {
    const addresses = book([{ ip: "10.0.0.1" }, { ip: "10.0.0.2" }, { ip: "::1" }]);
    const tried = Array.from({ length: 5 }, () => {
        const { ipAddress, port } = addresses.resolve(2);
        addresses.countFailure({ ipAddress, port });
        return ipAddress;
    });
    expect(tried).toEqual(["10.0.0.1", "10.0.0.2", "::1", "10.0.0.1", "10.0.0.2"]);
});

test("a failure counts only against its own address", () => {
    const addresses = book([{ ip: "10.0.0.1" }, { ip: "10.0.0.2" }, { ip: "10.0.1.1", media: true }, { ip: "10.0.1.2", media: true }]);
    addresses.fail(2, true);
    expect([addresses.resolve(2, true).ipAddress, addresses.resolve(2).ipAddress]).toEqual(["10.0.1.2", "10.0.0.1"]);
    addresses.fail(2, false);
    expect([addresses.resolve(2, true).ipAddress, addresses.resolve(2).ipAddress]).toEqual(["10.0.1.2", "10.0.0.2"]);
});

test("a content server has addresses of its own", () => {
    const addresses = book([{ ip: "10.0.2.1", cdn: true }, { ip: "10.0.2.2", cdn: true }]);
    addresses.fail(2, false);
    expect(addresses.cdn(2)?.ipAddress).toBe("10.0.2.2");
});

test("the saved address comes back with its port", () => {
    const addresses = book();
    const saved = { id: 2, ipAddress: "10.0.0.1", port: 8443 };
    const second = addresses.next(2, saved.ipAddress, saved.port, saved);
    const third = addresses.next(2, second.ipAddress, second.port, saved);
    expect([second, third]).toEqual([{ id: 2, ipAddress: "149.154.167.51", port: 443 }, saved]);
});

test("a saved IPv6 address does not keep the client from IPv4", () => {
    const addresses = book([], true);
    const saved = { id: 2, ipAddress: "2001:67c:4e8:f002::1", port: 443 };
    const tried = [saved];
    for (let i = 0; i < 3; i++) tried.push(addresses.next(2, tried[i].ipAddress, tried[i].port, saved));
    expect(tried.map(({ ipAddress }) => ipAddress)).toEqual([
        saved.ipAddress,
        "2001:067c:04e8:f002:0000:0000:0000:000a",
        "149.154.167.51",
        saved.ipAddress,
    ]);
});

test("two arguments still name the address after the failed one", () => {
    expect(book().next(2, "10.0.0.1")).toEqual({ id: 2, ipAddress: "149.154.167.51", port: 443 });
});
