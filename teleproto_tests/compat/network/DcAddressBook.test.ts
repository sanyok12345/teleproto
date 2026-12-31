import { expect, test } from "vitest";
import { Api } from "../../../teleproto";
import { DcAddressBook } from "../../../teleproto/network";

function book(...ips: string[]) {
    const addresses = new DcAddressBook({ testServers: false, webSocket: false, proxied: false, ipv6: () => false });
    addresses.setOptions(ips.map((ipAddress) => new Api.DcOption({ id: 2, port: 443, ipAddress, cdn: ipAddress === "10.0.0.9" })));
    return addresses;
}

const address = (ipAddress: string) => expect.objectContaining({ id: 2, ipAddress, port: 443 });

test("next() gives another address than the failed one, and the failed one when all have failed", () => {
    const addresses = book("10.0.0.1", "10.0.0.3");
    expect([addresses.next(2, "10.0.0.1"), addresses.next(2, "10.0.0.3")]).toEqual([address("10.0.0.3"), address("10.0.0.1")]);
    expect(book().next(2, "10.0.0.1").ipAddress).toMatch(/^(149\.154\.167\.51|95\.161\.76\.100)$/);
});

test("fail() blames the address in use and counts the failures of a data center", () => {
    const addresses = book("10.0.0.1", "10.0.0.3");
    expect([addresses.fail(2, false), addresses.resolve(2), addresses.fail(2, false), addresses.fail(2, true)]).toEqual([1, address("10.0.0.3"), 2, 1]);
});

test("cdn() knows content servers only", () => {
    expect([book("10.0.0.9").cdn(2), book("10.0.0.1").cdn(2)]).toEqual([address("10.0.0.9"), undefined]);
});
