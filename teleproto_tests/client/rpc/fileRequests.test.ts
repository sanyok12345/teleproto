import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../../teleproto";
import { Logger } from "../../../teleproto/extensions";
import { downloadDcId, uploadDcId } from "../../../teleproto/network";
import { FakeServer, clientOf, config, knownKey } from "../../network/fakeServer";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const file = new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.alloc(4) });
const location = new Api.InputDocumentFileLocation({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(0), thumbSize: "" });
const get = () => new Api.upload.GetFile({ location, offset: bigInt(0), limit: 4096 });
const save = () => new Api.upload.SaveFilePart({ fileId: bigInt(1), filePart: 0, bytes: Buffer.alloc(4) });

async function connected(answer: (request: unknown) => ReturnType<FakeServer["answer"]>) {
    const server = new FakeServer();
    const addresses = [2, 4].flatMap((id) => [{ id, ip: `10.0.0.${id}` }, { id, ip: `10.0.1.${id}`, mediaOnly: true }]);
    server.answer = (request) => {
        if (request instanceof Api.help.GetConfig) return config(addresses);
        return request instanceof Api.upload.SaveFilePart ? { getBytes: () => Buffer.from("b5757299", "hex") } : answer(request);
    };
    const client = clientOf(server, { baseLogger: new Logger("none" as never) });
    client.session.setDC(2, "10.0.0.2", 443);
    client.session.setAuthKey(knownKey(), 4);
    const connecting = client.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    const session = vi.spyOn(client._network, "getSession");
    const used = async (request: Api.AnyRequest, dcId?: number) => {
        session.mockClear();
        const asked = client.invoke(request, dcId);
        await vi.advanceTimersByTimeAsync(2000);
        await asked;
        return [...new Set(session.mock.calls.map(([id]) => id))];
    };
    return { client, server, used };
}

test("files that a program asks for by itself use the sessions for files, wherever they are", async () => {
    let isElsewhere = false;
    const { client, server, used } = await connected((request) => {
        if (!(request instanceof Api.upload.GetFile)) return undefined;
        const answer = isElsewhere ? new Api.RpcError({ errorCode: 303, errorMessage: "FILE_MIGRATE_4" }) : file;
        isElsewhere = false;
        return answer;
    });
    const [home, abroad] = [2, 4].map((id) => [downloadDcId(id, 0), downloadDcId(id, 1)]);
    expect([await used(get(), 4), await used(get()), await used(get(), 2)]).toEqual([abroad, home, home]);
    for (const request of [get(), new Api.InvokeWithTakeout({ takeoutId: bigInt(1), query: get() })]) {
        isElsewhere = true;
        expect(await used(request)).toEqual([...home, ...abroad]);
    }
    expect(new Set(server.dialed.slice(1))).toEqual(new Set(["10.0.1.2:443", "10.0.1.4:443"]));
    expect(await used(save())).toEqual([0, 1, 2, 3].map((index) => uploadDcId(2, index)));
    await client.destroy();
});

test("files that a program asks for by itself come also where the servers for files cannot be reached", async () => {
    const { client, server, used } = await connected((request) => (request instanceof Api.upload.GetFile ? file : undefined));
    server.accept = (address) => {
        if (address.startsWith("10.0.1.")) throw new Error("EHOSTUNREACH");
    };
    await used(get());
    await used(get(), 4);
    expect(server.seen("upload.GetFile")).toHaveLength(2);
    await client.destroy();
});

test("a program that loads files without a connection is refused as before", async () => {
    const { client } = await connected(() => undefined);
    await client.disconnect();
    await expect(client.invoke(save())).rejects.toThrow("while disconnected");
    await client.destroy();
});

test("a request with the number of the home data center uses the main connection, after a stop one of its own", async () => {
    const { client, server, used } = await connected((request) => (request instanceof Api.help.GetNearestDc ? new Api.NearestDc({ country: "NL", thisDc: 2, nearestDc: 2 }) : undefined));
    expect(await used(new Api.help.GetNearestDc(), 2)).toEqual([]);
    expect(server.dialed).toEqual(["10.0.0.2:443"]);
    await client.disconnect();
    expect(await used(new Api.help.GetNearestDc(), 2)).toEqual([2]);
    expect(server.dialed).toHaveLength(2);
    await client.destroy();
});
