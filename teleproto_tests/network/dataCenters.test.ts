import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { Logger } from "../../teleproto/extensions";
import { doAuthentication, type PlainSender } from "../../teleproto/network";
import { downloadDcId, downloadSmallDcId, serverDcId, uploadDcId } from "../../teleproto/network/dc/dcId";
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

test("temporary keys are made for the servers that give out files or for the others", async () => {
    const client = clientOf(new FakeServer(), { pfs: true });
    client.session.setAuthKey(knownKey(), 4);
    const make = vi.spyOn(client, "_makeSender");
    vi.spyOn(client, "_connectSender").mockImplementation(async (sender) => sender);
    for (const id of [downloadDcId(4, 0), downloadSmallDcId(4, 0), uploadDcId(4, 0)]) await client._network.getSession(id).ensureConnected();
    expect(make.mock.calls.map(([, , , , binding]) => binding?.dcParam)).toEqual([-4, -4, 4]);
    await client.destroy();
});
