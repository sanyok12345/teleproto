import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { Logger } from "../../teleproto/extensions";
import { PlainSender, doAuthentication } from "../../teleproto/network";
import { serverDcId } from "../../teleproto/network/connection/serverDcId";
import { downloadDcId, downloadSmallDcId, uploadDcId } from "../../teleproto/network/dc/dcId";
import type { RequestState } from "../../teleproto/network";
import { MemorySession } from "../../teleproto/sessions";
import { FakeServer, clientOf, config, knownKey } from "./fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const nearest = (thisDc: number) => new Api.NearestDc({ country: "NL", thisDc, nearestDc: thisDc });
const refusal = (errorCode: number, errorMessage: string) => new Api.RpcError({ errorCode, errorMessage });

async function connected(answer: (request: unknown, dcId: number) => ReturnType<FakeServer["answer"]>) {
    const server = new FakeServer();
    const dcOptions = [2, 4].map((id) => ({ id, ip: `10.0.0.${id}` }));
    const dcAt = () => Number(server.dialed.at(-1)!.split(":")[0].at(-1)) || 2;
    server.answer = (request) => (request instanceof Api.help.GetConfig ? config(dcOptions) : answer(request, dcAt()));
    const client = clientOf(server);
    client.session.setDC(2, "10.0.0.2", 443);
    client.session.setAuthKey(knownKey(), 4);
    client._log.setLevel("none" as never);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    return { client, server };
}

test("requests that run while the account moves go on at its new data center", async () => {
    let asked = 0;
    const { client, server } = await connected((request, dcId) => {
        if (!(request instanceof Api.help.GetNearestDc)) return undefined;
        if (dcId === 4) return nearest(4);
        return ++asked < 3 ? refusal(303, "USER_MIGRATE_4") : undefined;
    });
    const ask = () => client.invoke(new Api.help.GetNearestDc());
    const running = [ask(), ask(), ask(), ask()];
    await vi.advanceTimersByTimeAsync(0);
    const late = ask();
    await vi.advanceTimersByTimeAsync(1000);
    const answers = await Promise.all([...running, late]);
    expect(answers.map(({ thisDc }) => thisDc)).toEqual([4, 4, 4, 4, 4]);
    expect([server.dialed, client.session.dcId]).toEqual([["10.0.0.2:443", "10.0.0.4:443"], 4]);
    await client.destroy();
});

test("a client stopped while the account moves refuses what was asked", async () => {
    const { client, server } = await connected((request, dcId) => (request instanceof Api.help.GetNearestDc && dcId === 2 ? refusal(303, "USER_MIGRATE_4") : undefined));
    server.accept = () => new Promise(() => {});
    const asked = [1, 2].map(() => client.invoke(new Api.help.GetNearestDc()).catch(({ message }) => message));
    await vi.advanceTimersByTimeAsync(10);
    await client.disconnect();
    await vi.advanceTimersByTimeAsync(1000);
    for (const message of await Promise.all(asked)) expect(message).toMatch(/cancelled|Disconnected|while disconnected/);
    await client.destroy();
});

test("a client stopped before it knows the new address does not connect there", async () => {
    const { client, server } = await connected(() => undefined);
    vi.spyOn(client, "getDC").mockImplementation(async () => {
        await client.disconnect();
        return { id: 4, ipAddress: "10.0.0.4", port: 443 };
    });
    await expect(client._switchDC(4)).rejects.toThrow("Connection attempt cancelled");
    expect(server.dialed).toEqual(["10.0.0.2:443"]);
    await client.destroy();
});

test("a move that is asked for again while it runs is not started anew", async () => {
    const { client, server } = await connected(() => undefined);
    server.accept = () => new Promise((resolve) => setTimeout(resolve, 100));
    const first = client._switchDC(4);
    await vi.advanceTimersByTimeAsync(50);
    const second = client._switchDC(4);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
    expect(server.dialed).toEqual(["10.0.0.2:443", "10.0.0.4:443"]);
    await client.destroy();
});

test("a request for the home data center uses the main connection", async () => {
    const { client, server } = await connected((request) => (request instanceof Api.help.GetNearestDc ? nearest(2) : undefined));
    const lease = vi.spyOn(client, "_leaseSender");
    expect(await client.invoke(new Api.help.GetNearestDc(), 2)).toBeInstanceOf(Api.NearestDc);
    expect([lease.mock.calls.length, server.dialed]).toEqual([0, ["10.0.0.2:443"]]);
    await client.destroy();
});

test("a request for the home data center is answered after disconnect() and before connect()", async () => {
    const { client, server } = await connected((request) => (request instanceof Api.help.GetNearestDc ? nearest(2) : undefined));
    await client.disconnect();
    const late = client.invoke(new Api.help.GetNearestDc(), 2);
    await vi.advanceTimersByTimeAsync(100);
    expect((await late).thisDc).toBe(2);
    await expect(client.invoke(new Api.help.GetNearestDc())).rejects.toThrow("while disconnected");
    await client.destroy();
    const fresh = clientOf(server);
    fresh._log.setLevel("none" as never);
    const early = fresh.invoke(new Api.help.GetNearestDc(), 2);
    const connecting = fresh.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    expect((await early).thisDc).toBe(2);
    await fresh.destroy();
});

test("files asked for at the home data center do not use the main connection", async () => {
    const file = new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(4) });
    const { client, server } = await connected((request) => (request instanceof Api.upload.GetFile ? file : undefined));
    const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(0), thumbSize: "" });
    const get = new Api.upload.GetFile({ location, offset: bigInt(0), limit: 4096 });
    for (const request of [get, new Api.InvokeWithTakeout({ takeoutId: bigInt(1), query: get })]) {
        const asked = client.invoke(request, 2);
        await vi.advanceTimersByTimeAsync(100);
        expect(await asked).toBeInstanceOf(Api.upload.File);
    }
    expect(server.dialed).toHaveLength(2);
    await client.destroy();
});

test("a request that belongs to another data center is sent there", async () => {
    const question = new Api.help.GetNearestDc();
    const forBusiness = new Api.InvokeWithBusinessConnection({ connectionId: "shop", query: question });
    for (const [name, asked] of [["STATS_MIGRATE_4", question], ["USER_MIGRATE_4", forBusiness]] as const) {
        const { client } = await connected((request) => (request instanceof Api.help.GetNearestDc ? refusal(303, name) : undefined));
        const release = vi.fn();
        const sender = { userDisconnected: false, cancelRequest() {}, addStateToQueue: (state: RequestState) => state.resolve(nearest(4)) };
        const lease = vi.spyOn(client, "_leaseSender").mockResolvedValue({ sender: sender as never, release });
        expect(((await client.invoke(asked)) as Api.NearestDc).thisDc).toBe(4);
        expect([lease.mock.calls, release.mock.calls.length, client.session.dcId]).toEqual([[[4]], 1, 2]);
        await client.destroy();
    }
});

test("a program that loads files by itself learns their data center", async () => {
    const { client } = await connected((request) => (request instanceof Api.help.GetNearestDc ? refusal(303, "FILE_MIGRATE_4") : undefined));
    await expect(client.invoke(new Api.help.GetNearestDc())).rejects.toMatchObject({ name: "FileMigrateError", newDc: 4 });
    await client.destroy();
});

test("a request of the account before a logout is not sent by the next one", async () => {
    let asked = 0;
    const { client } = await connected((request) => {
        if (request instanceof Api.auth.LogOut) return new Api.auth.LoggedOut({});
        return request instanceof Api.help.GetNearestDc ? (++asked === 1 ? refusal(420, "FLOOD_WAIT_5") : nearest(2)) : undefined;
    });
    const refused = expect(client.invoke(new Api.help.GetNearestDc())).rejects.toThrow("disconnected");
    await vi.advanceTimersByTimeAsync(1000);
    await client.logOut();
    client._sender = { addStateToQueue: (state: RequestState) => state.resolve(nearest(2)) } as never;
    await vi.advanceTimersByTimeAsync(5000);
    await refused;
    expect(asked).toBe(1);
});

test("a client stopped just before a move does not connect again", async () => {
    const { client, server } = await connected((request) => {
        if (request instanceof Api.help.GetNearestDc) return refusal(303, "PHONE_MIGRATE_4");
        return request instanceof Api.updates.GetState ? new Promise(() => {}) : undefined;
    });
    const asked = client.invoke(new Api.help.GetNearestDc()).catch(({ message }) => message);
    await vi.advanceTimersByTimeAsync(10);
    await client.disconnect();
    await vi.advanceTimersByTimeAsync(1000);
    expect([await asked, server.dialed, client.session.dcId]).toEqual([expect.stringContaining("while disconnected"), ["10.0.0.2:443"], 2]);
    await client.destroy();
});

test("a key is made for the data center it will be used at", async () => {
    expect([serverDcId(2, false), serverDcId(2, true), serverDcId(4, false, true), serverDcId(4, true, true)]).toEqual([2, 10002, -4, -10004]);
    const pq = Buffer.from("17ed48941a08f981", "hex");
    const fingerprint = bigInt("-3414540481677951611");
    const inner = async (params?: { dc: number; expiresIn?: number }) => {
        const made: string[] = [];
        const kinds = [Api.PQInnerData, Api.PQInnerDataDc, Api.PQInnerDataTempDc].map((kind) => {
            const original = kind.prototype.getBytes;
            return vi.spyOn(kind.prototype, "getBytes").mockImplementation(function (this: any) {
                made.push([this.className, this.dc, this.expiresIn].filter((part) => part !== undefined).join(" "));
                return original.call(this);
            });
        });
        const send = async (request: any) => {
            if (!(request instanceof Api.ReqPqMulti)) throw new Error("enough");
            return new Api.ResPQ({ nonce: request.nonce, serverNonce: bigInt(1), pq, serverPublicKeyFingerprints: [fingerprint] });
        };
        await expect(doAuthentication({ send } as unknown as PlainSender, new Logger("none" as never), params)).rejects.toThrow("enough");
        for (const kind of kinds) kind.mockRestore();
        return made;
    };
    expect(await inner({ dc: 2 })).toEqual(["PQInnerDataDc 2"]);
    expect(await inner({ dc: -4, expiresIn: 3600 })).toEqual(["PQInnerDataTempDc -4 3600"]);
    expect(await inner()).toEqual(["PQInnerData"]);
});

test("the address tells a test server also without the option", () => {
    const isTest = (testServers: boolean, ipAddress: string) => {
        const client = new TelegramClient(new MemorySession(), 1, "hash", { testServers });
        return client._createConnection({ id: 2, ipAddress, port: 443 }).testServers;
    };
    expect([isTest(false, "149.154.167.40"), isTest(false, "149.154.167.51"), isTest(false, "10.0.0.2")]).toEqual([true, false, false]);
    expect([isTest(true, "149.154.167.40"), isTest(true, "149.154.167.51"), isTest(true, "10.0.0.2")]).toEqual([true, false, true]);
});

test("a key names a test data center when its connection leads to one", async () => {
    vi.spyOn(PlainSender.prototype, "send").mockImplementation(async (request: any) => {
        return new Api.ResPQ({ nonce: request.nonce, serverNonce: bigInt(1), pq: Buffer.from("17ed48941a08f981", "hex"), serverPublicKeyFingerprints: [] });
    });
    const named = new Set<string>();
    for (const kind of [Api.PQInnerDataDc, Api.PQInnerDataTempDc]) {
        vi.spyOn(kind.prototype, "getBytes").mockImplementation(function (this: any) {
            named.add(`${this.className} ${this.dc}`);
            return Buffer.alloc(4);
        });
    }
    for (const [testServers, dc] of [[true, 10002], [false, 2]] as const) {
        const server = new FakeServer();
        const client = clientOf(server, { connectionRetries: 0 });
        client._log.setLevel("none" as never);
        const connection = () => Object.assign(server.connection(), { testServers, clone: connection });
        vi.mocked(client._createConnection).mockImplementation(connection);
        client.session.setAuthKey(undefined, 2);
        await expect(client.connect()).rejects.toThrow("fingerprints");
        const checking = client._validateAuthKey(2, knownKey(), connection());
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await checking).toBeUndefined();
        expect([...named]).toEqual([`PQInnerDataDc ${dc}`, `PQInnerDataTempDc ${dc}`]);
        named.clear();
        await client.destroy();
    }
    vi.restoreAllMocks();
});

test("temporary keys are made for the servers that give out files or for the others", async () => {
    const client = clientOf(new FakeServer(), { pfs: true });
    client.session.setAuthKey(knownKey(), 4);
    const make = vi.spyOn(client, "_makeSender");
    vi.spyOn(client, "_connectSender").mockImplementation(async (sender) => sender);
    for (const id of [downloadDcId(4, 0), downloadSmallDcId(4, 0), uploadDcId(4, 0)]) await client._network.getSession(id).ensureConnected();
    expect(make.mock.calls.map(([, , , , binding]) => binding?.dcParam)).toEqual([-4, -4, 4]);
    await client.destroy();
});
