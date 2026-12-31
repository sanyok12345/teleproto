import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../../teleproto";
import { _serverKeys, addServerKey } from "../../../../teleproto/crypto/RSA";
import { RPCMessageToError } from "../../../../teleproto/errors";
import { CdnKeys } from "../../../../teleproto/network/dc/authorization/CdnKeys";
import { DcState } from "../../../../teleproto/network/dc/pool/DcState";
import type { PoolClient } from "../../../../teleproto/network/dc/pool/PoolClient";
import { Telegram } from "../telegram";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const servers = [203, 203, 204].map((dcId) => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return new Api.CdnPublicKey({ dcId, publicKey: publicKey.export({ type: "pkcs1", format: "pem" }) as string });
});
let [first, second, third]: bigInt.BigInteger[] = [];

beforeAll(async () => {
    [first, second, third] = await Promise.all(servers.map(({ publicKey }) => addServerKey(publicKey, new Map())));
});

function asking() {
    const startedAt = performance.now();
    const askedAt: number[] = [];
    const home = { answerMs: 0, publicKeys: servers, refusals: [] as Error[] };
    const client = { _sender: { userDisconnected: false }, _log: { debug: vi.fn() } };
    const invoke = async () => {
        askedAt.push(performance.now() - startedAt);
        const { publicKeys, answerMs } = home;
        if (answerMs) await new Promise((resolve) => setTimeout(resolve, answerMs));
        const refused = home.refusals.shift();
        if (refused) throw refused;
        return new Api.CdnConfig({ publicKeys });
    };
    const keys = new CdnKeys({ ...client, invoke } as unknown as PoolClient);
    const dcs = new Map([203, 204].map((dcId) => [dcId, new DcState(dcId)]));
    const prepare = (...dcIds: number[]) => dcIds.forEach((dcId) => keys.prepare(dcs.get(dcId)!));
    const offer = async (dcId: number, ...offered: bigInt.BigInteger[]) => (await dcs.get(dcId)!.findServerKey!(offered))?.fingerprint;
    return { client, home, keys, askedAt, prepare, offer };
}

const floodWait = (seconds: number) => RPCMessageToError(new Api.RpcError({ errorCode: 420, errorMessage: `FLOOD_WAIT_${seconds}` }), new Api.help.GetCdnConfig());

test("one question brings the keys of all content servers, and each is good for its own data center only", async () => {
    const { askedAt, prepare, offer } = asking();
    const known = _serverKeys.size;
    prepare(203, 204);
    expect(await Promise.all([offer(203, third, second), offer(204, third)])).toEqual([second, third]);
    prepare(203, 204);
    expect([askedAt, _serverKeys.size]).toEqual([[0], known]);
});

test("a content server that offers an unknown key makes the client ask again, at most once a second", async () => {
    const { askedAt, prepare, offer } = asking();
    prepare(203);
    for (let attempt = 0; attempt < 4; attempt++) {
        void offer(203, bigInt(1));
        await vi.advanceTimersByTimeAsync(600);
    }
    expect(askedAt).toEqual([0, 1000, 2000]);
});

test("the keys of a content server that offers an unknown one are replaced", async () => {
    const { home, prepare, offer } = asking();
    prepare(203);
    expect(await offer(203, first)).toBe(first);
    home.publicKeys = [servers[1]];
    expect(await offer(203, bigInt(1))).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect([await offer(203, second), await offer(203, first)]).toEqual([second, undefined]);
});

test("the question is repeated once a second until there is an answer with the keys", async () => {
    const { home, askedAt, prepare, offer } = asking();
    home.refusals = [new Error("no answer")];
    home.publicKeys = [servers[2]];
    prepare(203);
    await vi.advanceTimersByTimeAsync(0);
    const found = [offer(203, first), offer(203, first)];
    await vi.advanceTimersByTimeAsync(1500);
    home.publicKeys = servers;
    const late = offer(203, first);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([await Promise.all(found), await late, askedAt]).toEqual([[undefined, undefined], first, [0, 1000, 2000]]);
});

test("a wait that Telegram asks for is kept, and no key exchange waits for its end", async () => {
    const { home, askedAt, prepare, offer } = asking();
    home.refusals = [floodWait(3600)];
    prepare(203);
    await vi.advanceTimersByTimeAsync(3_500_000);
    expect([await offer(203, first), askedAt]).toEqual([undefined, [0]]);
    await vi.advanceTimersByTimeAsync(100_000);
    expect([await offer(203, first), askedAt]).toEqual([first, [0, 3_600_000]]);
});

test("a stopped client does not go on asking and leaves no timer, a new start asks at once", async () => {
    const { client, home, keys, askedAt, prepare, offer } = asking();
    home.refusals = [floodWait(3600), new Error("disconnected")];
    prepare(203);
    await vi.advanceTimersByTimeAsync(5000);
    keys.stop();
    expect(vi.getTimerCount()).toBe(0);
    prepare(203);
    client._sender.userDisconnected = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect([askedAt, vi.getTimerCount()]).toEqual([[0, 5000], 0]);
    client._sender.userDisconnected = false;
    prepare(203);
    await vi.advanceTimersByTimeAsync(0);
    expect([await offer(203, first), askedAt.length]).toEqual([first, 3]);
});

test("a program that loads the keys itself learns that they were refused", async () => {
    const { home, keys, askedAt } = asking();
    home.refusals = [new Error("METHOD_INVALID")];
    await expect(keys.load()).rejects.toThrow("METHOD_INVALID");
    const loading = Promise.all([keys.load(), keys.load()]);
    await vi.advanceTimersByTimeAsync(1000);
    await loading;
    expect(askedAt).toEqual([0, 1000]);
});

test("a content server is dialed while Telegram is asked for its keys, only the key exchange waits for them", async () => {
    const telegram = new Telegram((request) => (request instanceof Api.help.GetCdnConfig ? new Promise(() => {}) : undefined));
    const client = await telegram.connected();
    client._network.getSession(203).ensureConnected().catch(() => {});
    await vi.advanceTimersByTimeAsync(5);
    expect([telegram.dialed, telegram.asked]).toEqual([["dc2", "dc203"], ["help.GetCdnConfig at dc2"]]);
    await client.destroy();
    expect(vi.getTimerCount()).toBe(0);
});
