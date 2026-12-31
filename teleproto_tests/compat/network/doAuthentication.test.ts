import { afterEach, expect, test } from "vitest";
import { doAuthentication, PlainSender } from "../../../teleproto/network";
import { MTProtoPlainSender } from "../../../teleproto/compat/network/MTProtoPlainSender";
import { checkDhParams, isDhValueInRange } from "../../../teleproto/compat/network/authKeyExchange";
import { _serverKeys } from "../../../teleproto/crypto/RSA";
import { KeyServer } from "../../network/keyServer";
import { logger } from "../../network/openSession";

const known = [..._serverKeys.keys()];
afterEach(() => {
    for (const fingerprint of _serverKeys.keys()) if (!known.includes(fingerprint)) _serverKeys.delete(fingerprint);
});

test("a program can agree on a key by itself, permanent or temporary, for any data center", async () => {
    const server = await KeyServer.create(_serverKeys);
    const { authKey, timeOffset, serverSalt } = await doAuthentication(new PlainSender(server.connection(), logger), logger);
    expect([authKey.getKey(), Math.abs(timeOffset) <= 1.1, serverSalt.isZero()]).toEqual([server.keys[0], true, false]);
    const temporary = await doAuthentication(new MTProtoPlainSender(server.connection(), logger), logger, { dc: -4, expiresIn: 3600 });
    expect([temporary.authKey.getKey(), server.inner.map(({ className }) => className)]).toEqual([server.keys[1], ["PQInnerData", "PQInnerDataTempDc"]]);
    expect(server.inner[1]).toMatchObject({ dc: -4, expiresIn: 3600 });
});

test("the checks of the numbers can be used alone", () => {
    const prime = 2n ** 2047n + 1n;
    expect([isDhValueInRange(1n, prime), isDhValueInRange(2n ** 2000n, prime)]).toEqual([false, true]);
    expect(() => checkDhParams(prime, 3, 2n ** 2000n)).toThrow();
});
