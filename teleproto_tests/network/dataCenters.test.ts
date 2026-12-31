import { afterEach, beforeEach, expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import type { RequestState } from "../../teleproto/network";
import { FakeServer, answered, clientOf, config, knownKey } from "./fakeServer";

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

test("a request for the home data center uses the main connection", async () => {
    const { client, server } = await connected((request) => (request instanceof Api.help.GetNearestDc ? nearest(2) : undefined));
    expect(await answered(client.invoke(new Api.help.GetNearestDc(), 2))).toBeInstanceOf(Api.NearestDc);
    expect(server.dialed).toEqual(["10.0.0.2:443"]);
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
        const session = { userDisconnected: false, cancelRequest() {}, addStateToQueue: (state: RequestState) => state.resolve(nearest(4)) };
        const slots = vi.spyOn(client._network, "getSession").mockReturnValue(session as never);
        expect(((await answered(client.invoke(asked))) as Api.NearestDc).thisDc).toBe(4);
        expect([slots.mock.calls, client.session.dcId]).toEqual([[[4]], 2]);
        await client.destroy();
    }
});

test("a program that loads files by itself learns their data center", async () => {
    const { client } = await connected((request) => (request instanceof Api.help.GetNearestDc ? refusal(303, "FILE_MIGRATE_4") : undefined));
    await expect(answered(client.invoke(new Api.help.GetNearestDc()))).rejects.toMatchObject({ name: "FileMigrateError", newDc: 4 });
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
    await answered(client.logOut());
    client._sender = { addStateToQueue: (state: RequestState) => state.resolve(nearest(2)) } as never;
    await vi.advanceTimersByTimeAsync(5000);
    await refused;
    expect(asked).toBe(1);
});
